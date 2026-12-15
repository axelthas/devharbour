import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
	appendFile,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	writeFile
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { AGENT_ROOT, listArtifacts, MAX_ARTIFACT } from '../agentSessions.js';
import { artifactDescription } from './manifest.js';

const ARTIFACT_ROOT = process.env.DASHBOARD_ARTIFACT_ROOT ?? join(dirname(AGENT_ROOT), 'artifacts');
const ID = /^[a-f0-9]{64}$/;
const VERSION = /^[a-f0-9]{40}$/;
const SCRATCH = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const run = promisify(execFile);

interface PageSource {
	id: string;
	kind: 'page';
	name: string;
	source: string;
	path: string;
	session?: string;
	/** What the Page is for. Metadata only; it never enters the Page history. */
	description?: string;
}

interface PageVersion {
	commit: string;
	date: string;
}

/** Run Git only against repositories owned by the library. Do not use operator Git config or hooks. */
async function git(directory: string, ...args: string[]): Promise<string> {
	const result = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
		cwd: directory,
		encoding: 'utf8',
		maxBuffer: MAX_ARTIFACT + 65536,
		timeout: 15_000,
		env: {
			PATH: process.env.PATH,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_AUTHOR_NAME: 'DevHarbour',
			GIT_AUTHOR_EMAIL: 'devharbour@localhost',
			GIT_COMMITTER_NAME: 'DevHarbour',
			GIT_COMMITTER_EMAIL: 'devharbour@localhost'
		}
	});
	return result.stdout;
}

/** Read a regular bounded file from a canonical path without following final symlinks. */
async function readSource(file: string): Promise<string | undefined> {
	try {
		if ((await realpath(file)) !== file) return;
		const handle = await open(
			file,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
		);
		try {
			const stat = await handle.stat();
			if (!stat.isFile() || stat.size > MAX_ARTIFACT) return;
			const data = Buffer.alloc(stat.size + 1);
			let offset = 0;
			while (offset < data.length) {
				const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
				if (!bytesRead) break;
				offset += bytesRead;
			}
			const final = await handle.stat();
			if (offset !== stat.size || stat.mtimeMs !== final.mtimeMs || stat.ctimeMs !== final.ctimeMs)
				return;
			return data.subarray(0, offset).toString('utf8');
		} finally {
			await handle.close();
		}
	} catch (cause) {
		if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((cause as NodeJS.ErrnoException).code ?? ''))
			return;
		throw cause;
	}
}

/** Own the central snapshots while leaving the session copy available to older Agents. */
export function createPageLibrary(root = ARTIFACT_ROOT, sessions = AGENT_ROOT) {
	const queues = new Map<string, Promise<void>>();

	/** Find only real artifact directories; never follow a redirected entry. */
	async function directory(id: string): Promise<string | undefined> {
		if (!ID.test(id)) return;
		const path = join(root, id);
		if ((await realpath(path).catch(() => '')) === path) return path;
	}

	/** Return metadata for a library Page. */
	async function metadata(path: string): Promise<PageSource> {
		return JSON.parse(await readFile(join(path, 'page.json'), 'utf8')) as PageSource;
	}

	/** Serialize saves for a Page. Other Pages can save independently. */
	async function save(source: PageSource, content: () => Promise<string | undefined>) {
		const previous = queues.get(source.id) ?? Promise.resolve();
		const next = previous
			.catch(() => {})
			.then(async () => {
				const html = await content();
				if (html === undefined) return;
				const path = join(root, source.id);
				await mkdir(path, { recursive: true, mode: 0o700 });
				if (!(await directory(source.id))) throw new Error('Invalid artifact directory.');
				const old = await metadata(path).catch((cause: NodeJS.ErrnoException) => {
					if (cause.code !== 'ENOENT') throw cause;
				});
				if (!old || (source.session && old.session !== source.session)) {
					const tmp = join(path, `.page-${randomUUID()}`);
					// Keep a description that the operator wrote when an Agent session takes the Page over.
					const description = source.description ?? old?.description;
					const next = description ? { ...source, description } : source;
					await writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
					await rename(tmp, join(path, 'page.json'));
				}
				await git(
					path,
					'init',
					'--quiet',
					'--initial-branch=main',
					'--object-format=sha1',
					'--template='
				);
				const current = await git(path, 'show', 'HEAD:index.html').catch(() => undefined);
				if (current === html) return;
				await writeFile(join(path, 'index.html'), html, { mode: 0o600 });
				await git(path, 'add', '--', 'index.html');
				await git(
					path,
					'commit',
					'--quiet',
					'--no-gpg-sign',
					'-m',
					'Save Page',
					'--',
					'index.html'
				);
			});
		queues.set(source.id, next);
		try {
			await next;
		} finally {
			if (queues.get(source.id) === next) queues.delete(source.id);
		}
	}

	const tombstones = join(root, '.deleted-pages');

	/** Return the Page IDs that the operator deleted. */
	async function deleted(): Promise<Set<string>> {
		const text = await readFile(tombstones, 'utf8').catch(() => '');
		return new Set(text.split('\n').filter((line) => ID.test(line)));
	}

	/** Delete every version of one Page and keep it from being imported again. */
	async function remove(id: string) {
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const source = await metadata(path).catch(() => undefined);
		if (!source || source.kind !== 'page') throw new Error('Page not found.');
		await appendFile(tombstones, `${id}\n`, { mode: 0o600 });
		await rm(path, { recursive: true, force: true });
		return { id, name: source.name };
	}

	/** Capture every currently visible Page in one genuine Agent scratch folder. */
	async function capture(source: string, session?: string) {
		if (!SCRATCH.test(source)) return;
		const scratch = join(sessions, source);
		if ((await realpath(scratch).catch(() => '')) !== scratch) return;
		const removed = await deleted();
		for (const entry of await listArtifacts(scratch, Infinity)) {
			const id = createHash('sha256').update(`${source}/${entry.path}`).digest('hex');
			if (removed.has(id)) continue;
			await save({ id, kind: 'page', name: entry.name, source, path: entry.path, session }, () =>
				readSource(join(scratch, entry.path))
			);
		}
	}

	/** Create a central Page without allowing an Agent to pick a filesystem path. */
	async function create(name: string, html: string, session?: string) {
		const label = name.trim();
		if (!label || label.length > 80 || Buffer.byteLength(html) > MAX_ARTIFACT)
			throw new Error('Invalid Page name or content.');
		const source = randomUUID();
		const id = createHash('sha256').update(source).digest('hex');
		await save(
			{ id, kind: 'page', name: label, path: 'index.html', source, session },
			async () => html
		);
		return { id, name: label, kind: 'page' };
	}

	/** Save new HTML as the next version of an existing Page. */
	async function update(id: string, html: string) {
		if (Buffer.byteLength(html) > MAX_ARTIFACT) throw new Error('Invalid Page content.');
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const source = await metadata(path).catch(() => undefined);
		if (!source || source.kind !== 'page') throw new Error('Page not found.');
		await save(source, async () => html);
		const commit = (await git(path, 'rev-parse', 'HEAD')).trim();
		return { id, name: source.name, kind: 'page', commit };
	}

	/** Import old and offline-session Pages without depending on OpenCode availability. */
	async function discover() {
		const entries = await readdir(sessions, { withFileTypes: true }).catch(
			(cause: NodeJS.ErrnoException) => {
				if (cause.code === 'ENOENT') return [];
				throw cause;
			}
		);
		for (const entry of entries) {
			if (entry.isDirectory()) await capture(entry.name);
		}
	}

	/** List published Page snapshots, including those whose scratch folder no longer exists. */
	async function list() {
		const entries = await readdir(root, { withFileTypes: true }).catch(
			(cause: NodeJS.ErrnoException) => {
				if (cause.code === 'ENOENT') return [];
				throw cause;
			}
		);
		const pages = [];
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const path = await directory(entry.name);
			if (!path) continue;
			const source = await metadata(path).catch((cause: NodeJS.ErrnoException) => {
				if (cause.code !== 'ENOENT') throw cause;
			});
			if (!source) continue;
			const history = await git(path, 'log', '--format=%H %cI', '-1', 'HEAD').catch(() => '');
			if (!history) continue;
			const [commit, updated] = history.trim().split(' ');
			const first = await git(path, 'log', '--reverse', '--format=%cI', 'HEAD').catch(() => '');
			const created = first.split('\n')[0]?.trim() || updated;
			pages.push({
				id: entry.name,
				name: source.name,
				kind: source.kind,
				session: source.session,
				description: source.description,
				commit,
				created,
				updated
			});
		}
		return pages.sort((a, b) => b.updated.localeCompare(a.updated) || a.name.localeCompare(b.name));
	}

	/** Read only a version reachable from this Page's history. */
	async function preview(id: string, version?: string) {
		if (version !== undefined && !VERSION.test(version)) return;
		const path = await directory(id);
		if (!path) return;
		const source = await metadata(path).catch((cause: NodeJS.ErrnoException) => {
			if (cause.code !== 'ENOENT') throw cause;
		});
		if (!source) return;
		const raw = await git(path, 'log', '-n', '100', '--format=%H %cI', 'HEAD').catch(() => '');
		const versions: PageVersion[] = raw
			.trim()
			.split('\n')
			.filter(Boolean)
			.map((line) => {
				const [commit, date] = line.split(' ');
				return { commit, date };
			});
		const selected = version ?? versions[0]?.commit;
		if (!selected || !versions.some(({ commit }) => commit === selected)) return;
		return { html: await git(path, 'show', `${selected}:index.html`), selected, versions };
	}

	/** Save or clear what a Page is for, serialized with the other writes of the same Page. */
	async function describe(id: string, text: string) {
		const description = artifactDescription(text);
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const previous = queues.get(id) ?? Promise.resolve();
		const next = previous
			.catch(() => {})
			.then(async () => {
				const source = await metadata(path);
				const value: PageSource = { ...source, description };
				if (!description) delete value.description;
				const tmp = join(path, `.page-${randomUUID()}`);
				await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
				await rename(tmp, join(path, 'page.json'));
			});
		queues.set(id, next);
		await next;
	}

	return { capture, create, describe, discover, list, preview, remove, update };
}

export const pageLibrary = createPageLibrary();

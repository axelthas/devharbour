import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
	appendFile,
	mkdir,
	mkdtemp,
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
import { artifactRemote } from './gitCandidate.js';
import { MarketplaceError, marketplace, slugFor } from './marketplace.js';
import { backupSource, type BackupOptions, type SourceLink } from './sourceBackup.js';
import { defaultPreview, PREVIEW_LIMIT, validPreview } from './preview.js';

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
	/** What the Page is for. Metadata is copied into the published Page manifest. */
	description?: string;
	origin?: PageForgeLink;
	marketplace?: PageForgeLink;
	sourceLink?: SourceLink;
	shareTag?: string;
}

interface PageForgeLink {
	projectId: number;
	path: string;
	webUrl: string;
	forkOf?: number;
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
	const publishing = new Set<string>();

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
					const next = { ...old, ...source, ...(description ? { description } : {}) };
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
				origin: source.origin,
				marketplace: source.marketplace,
				sourceLink: source.sourceLink,
				shareTag: source.shareTag,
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

	/** Atomically update the locally stored forge identity without changing Page HTML. */
	async function links(
		id: string,
		values: Pick<PageSource, 'origin' | 'marketplace' | 'shareTag' | 'sourceLink'>
	) {
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const previous = queues.get(id) ?? Promise.resolve();
		const next = previous
			.catch(() => {})
			.then(async () => {
				const source = await metadata(path);
				const temp = join(path, `.page-${randomUUID()}`);
				try {
					await writeFile(temp, JSON.stringify({ ...source, ...values }), {
						mode: 0o600,
						flag: 'wx'
					});
					await rename(temp, join(path, 'page.json'));
				} finally {
					await rm(temp, { force: true });
				}
			});
		queues.set(id, next);
		try {
			await next;
		} finally {
			if (queues.get(id) === next) queues.delete(id);
		}
	}

	/** Install one already-reviewed Page without executing its HTML. */
	async function install(
		name: string,
		html: string,
		description: string | undefined,
		origin: PageForgeLink,
		fork?: PageForgeLink
	) {
		const clean = artifactDescription(description);
		const created = await create(name, html);
		if (clean) await describe(created.id, clean);
		await links(created.id, { origin, ...(fork ? { marketplace: fork } : {}) });
		return created;
	}

	/** Save a passive local preview, not HTML or an arbitrary remote URL. */
	async function replacePreview(id: string, image: Buffer) {
		if (image.length > PREVIEW_LIMIT || !validPreview(image))
			throw new Error('Use a PNG preview under 2 MB and at most 4096 × 4096 pixels.');
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const temp = join(path, `.preview-${randomUUID()}`);
		try {
			await writeFile(temp, image, { flag: 'wx', mode: 0o600 });
			await rename(temp, join(path, 'preview.png'));
		} finally {
			await rm(temp, { force: true });
		}
	}

	/** Read the operator's passive preview or the bundled default. */
	async function previewImage(id: string) {
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const source = await metadata(path);
		if (source.kind !== 'page') throw new Error('Page not found.');
		const image = await readFile(join(path, 'preview.png')).catch(() => undefined);
		return image && validPreview(image) ? image : defaultPreview();
	}

	/** Run Git with a temporary index, leaving the Page's own index and HEAD untouched. */
	async function indexedGit(path: string, index: string, ...args: string[]) {
		const result = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
			cwd: path,
			encoding: 'utf8',
			timeout: 20000,
			maxBuffer: MAX_ARTIFACT + 65536,
			env: {
				PATH: process.env.PATH,
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_CONFIG_GLOBAL: '/dev/null',
				GIT_NO_REPLACE_OBJECTS: '1',
				GIT_INDEX_FILE: index,
				GIT_AUTHOR_NAME: 'DevHarbour',
				GIT_AUTHOR_EMAIL: 'devharbour@localhost',
				GIT_COMMITTER_NAME: 'DevHarbour',
				GIT_COMMITTER_EMAIL: 'devharbour@localhost'
			}
		});
		return result.stdout.trim();
	}

	/** Make a reusable metadata-only commit at the exact selected Page revision. */
	async function publication(id: string, description: string) {
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const selected = await preview(id);
		if (!selected) throw new Error('Page not found.');
		const manifest = Buffer.from(
			`${JSON.stringify({ kind: 'page', templateVersion: 1, description }, null, 2)}\n`
		);
		const image = await previewImage(id);
		const key = createHash('sha256')
			.update(selected.selected)
			.update(manifest)
			.update(image)
			.digest('hex');
		const ref = `refs/devharbour/publications/${key}`;
		const known = await git(path, 'rev-parse', '--verify', ref).catch(() => undefined);
		if (known) return known.trim();
		const scratch = await mkdtemp(join(path, '.publication-'));
		const index = join(scratch, 'index');
		try {
			const manifestPath = join(scratch, 'devharbour.page.json');
			const imagePath = join(scratch, 'preview.png');
			await writeFile(manifestPath, manifest, { flag: 'wx', mode: 0o600 });
			await writeFile(imagePath, image, { flag: 'wx', mode: 0o600 });
			await indexedGit(path, index, 'read-tree', selected.selected);
			for (const [name, file] of [
				['devharbour.page.json', manifestPath],
				['preview.png', imagePath]
			]) {
				const hash = await indexedGit(path, index, 'hash-object', '-w', '--', file);
				await indexedGit(
					path,
					index,
					'update-index',
					'--add',
					'--cacheinfo',
					`100644,${hash},${name}`
				);
			}
			const tree = await indexedGit(path, index, 'write-tree');
			const commit = await indexedGit(
				path,
				index,
				'commit-tree',
				tree,
				'-p',
				selected.selected,
				'-m',
				'Update Page marketplace metadata'
			);
			await git(path, 'update-ref', ref, commit);
			return commit;
		} finally {
			await rm(scratch, { recursive: true, force: true });
		}
	}

	/** Back up the Page's saved history, without publishing a version. */
	async function backup(id: string, options: BackupOptions) {
		if (publishing.has(id)) throw new Error('Another GitLab action is running for this Page.');
		publishing.add(id);
		try {
			const path = await directory(id);
			if (!path) throw new Error('Page not found.');
			const page = await metadata(path);
			if (page.origin) throw new Error('A Marketplace install is not an editable source project.');
			await backupSource({
				name: page.name,
				commit: (await git(path, 'rev-parse', 'HEAD')).trim(),
				repo: join(path, '.git'),
				link: page.sourceLink,
				options,
				save: (sourceLink) => links(id, { sourceLink })
			});
		} finally {
			publishing.delete(id);
		}
	}

	/** Publish a Page repository only to the configured GitLab marketplace. */
	async function publish(
		id: string,
		input: { slug?: string; projectName?: string; visibility?: 'internal' | 'private' }
	) {
		if (publishing.has(id))
			throw new Error('Another publication is already running for this Page.');
		publishing.add(id);
		try {
			const path = await directory(id);
			if (!path) throw new Error('Page not found.');
			const source = await metadata(path);
			if (source.kind !== 'page') throw new Error('Page not found.');
			const description = artifactDescription(source.description);
			if (!description || description.length < 20)
				throw new Error('Describe what the Page is for in at least 20 characters.');
			if (source.origin && !source.marketplace)
				throw new Error('Remix this Page to publish your own variant.');
			const commit = await publication(id, description);
			const project = await marketplace.ensureProject({
				existing: source.marketplace?.projectId,
				name: source.name,
				projectName: input.projectName,
				slug: input.slug || slugFor(source.name),
				description,
				visibility: input.visibility === 'private' ? 'private' : 'internal'
			});
			const link = {
				projectId: project.id,
				path: project.path,
				webUrl: project.webUrl,
				forkOf: source.marketplace?.forkOf ?? project.forkOf
			};
			await links(id, { marketplace: link });
			const remote = artifactRemote(await marketplace.checkedRemote(project.httpUrl, project.path));
			const { tag, pushed } = await marketplace.versionFor(project.id, commit);
			const refs = [`${commit}:refs/tags/${tag}`];
			if (project.empty) refs.unshift(`${commit}:refs/heads/main`);
			if (!pushed) {
				const auth = await marketplace.gitEnv(remote);
				try {
					await run(
						'git',
						[
							'-c',
							'core.hooksPath=/dev/null',
							'-c',
							'protocol.file.allow=never',
							'-c',
							'http.followRedirects=false',
							'push',
							'--',
							remote,
							...refs
						],
						{
							cwd: path,
							encoding: 'utf8',
							timeout: 45000,
							maxBuffer: MAX_ARTIFACT,
							env: {
								PATH: process.env.PATH,
								HOME: process.env.HOME,
								GIT_CONFIG_NOSYSTEM: '1',
								GIT_CONFIG_GLOBAL: '/dev/null',
								GIT_TERMINAL_PROMPT: '0',
								GIT_ALLOW_PROTOCOL: 'https:ssh',
								...auth
							}
						}
					);
				} catch {
					throw new MarketplaceError(
						`Could not push ${tag} to ${project.path}. The project exists; retry reuses it.`
					);
				}
			}
			await marketplace.listProject(project.id, description);
			await links(id, { marketplace: link, shareTag: tag });
			return { path: project.path, tag, projectName: project.name };
		} finally {
			publishing.delete(id);
		}
	}

	return {
		backup,
		capture,
		create,
		describe,
		discover,
		install,
		list,
		preview,
		previewImage,
		publication,
		publish,
		remove,
		replacePreview,
		update
	};
}

export const pageLibrary = createPageLibrary();

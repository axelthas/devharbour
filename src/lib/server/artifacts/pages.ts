import type { InstalledRelease } from '../../artifactRelease.js';
import { artifactCommitMessage } from './commitMessage.js';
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
import {
	artifactBranch,
	artifactVersion,
	backupSource,
	fetchArtifactFork,
	ORIGIN_CHANGED,
	originSource,
	type BackupOptions,
	type SourceLink
} from './sourceBackup.js';
import { defaultPreview, PREVIEW_LIMIT, validPreview } from './preview.js';
import { requireEditable } from './ownership.js';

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
	installedRelease?: InstalledRelease;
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

interface PageWork {
	base: string;
	revision: string;
	html: string;
	message: string;
	updated: string;
	reportedBy?: { name: string; goal?: string };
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

	/** Serialize writes for one Page without blocking other Pages. */
	async function serial<T>(id: string, work: () => Promise<T>): Promise<T> {
		const next = (queues.get(id) ?? Promise.resolve()).then(work);
		const tail = next.then(
			() => {},
			() => {}
		);
		queues.set(id, tail);
		try {
			return await next;
		} finally {
			if (queues.get(id) === tail) queues.delete(id);
		}
	}

	/** Read the private working file; it is never included in Git or exported. */
	async function readWork(path: string): Promise<PageWork | undefined> {
		return readFile(join(path, 'working.json'), 'utf8')
			.then((text) => JSON.parse(text) as PageWork)
			.catch((cause: NodeJS.ErrnoException) => {
				if (cause.code !== 'ENOENT') throw cause;
				return undefined;
			});
	}

	/** Serialize initial saves and legacy scratch imports. */
	async function save(
		source: PageSource,
		content: () => Promise<string | undefined>,
		message = 'Save Page',
		legacy = false
	) {
		return serial(source.id, async () => {
			const html = await content();
			if (html === undefined) return;
			const path = join(root, source.id);
			await mkdir(path, { recursive: true, mode: 0o700 });
			if (!(await directory(source.id))) throw new Error('Invalid artifact directory.');
			const old = await metadata(path).catch((cause: NodeJS.ErrnoException) => {
				if (cause.code !== 'ENOENT') throw cause;
			});
			if (legacy && old && (await readWork(path))) return;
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
			await git(path, 'commit', '--quiet', '--no-gpg-sign', '-m', message, '--', 'index.html');
		});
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
			await save(
				{ id, kind: 'page', name: entry.name, source, path: entry.path, session },
				() => readSource(join(scratch, entry.path)),
				undefined,
				true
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

	/** An install is writable only from an owned origin project, or after an explicit fork. */
	async function editable(path: string) {
		const source = await metadata(path);
		if (source.kind !== 'page') throw new Error('Page not found.');
		await requireEditable(source, 'page');
		return source;
	}

	/**
	 * Link an owned install to its origin project before the first push.
	 * The install has local history only, so add a merge commit on top of the origin branch.
	 * Refuse when the origin Page changed after the install, so no remote change is lost.
	 */
	async function connectOrigin(id: string, path: string, page: PageSource) {
		if (page.sourceLink || !page.origin) return page;
		await requireEditable(page, 'page');
		const { link, head } = await originSource(page.origin, join(path, '.git'));
		const local = (await git(path, 'rev-parse', 'HEAD')).trim();
		const roots = (await git(path, 'rev-list', '--max-parents=0', local)).trim().split('\n');
		const installed = roots.length === 1 ? await git(path, 'show', `${roots[0]}:index.html`) : '';
		const remote = await git(path, 'show', `${head}:index.html`).catch(() => undefined);
		if (!installed || remote !== installed) throw new Error(ORIGIN_CHANGED);
		const commit = (
			await git(
				path,
				'commit-tree',
				`${local}^{tree}`,
				'-p',
				head,
				'-p',
				local,
				'-m',
				'Connect Page to its source project'
			)
		).trim();
		// Move HEAD only if no commit was added since the read above.
		await git(path, 'update-ref', 'HEAD', commit, local);
		await links(id, { sourceLink: link });
		return { ...page, sourceLink: link };
	}

	/** Record replacement HTML without touching the committed Page or published version. */
	async function stage(
		id: string,
		html: string,
		message?: unknown,
		expected?: string,
		reportedBy?: PageWork['reportedBy']
	) {
		if (Buffer.byteLength(html) > MAX_ARTIFACT) throw new Error('Invalid Page content.');
		const subject = artifactCommitMessage(message, 'Update Page');
		return serial(id, async () => {
			if (publishing.has(id)) throw new Error('A GitLab action is running for this Page.');
			const path = await directory(id);
			if (!path) throw new Error('Page not found.');
			const source = await editable(path);
			const base = (await git(path, 'rev-parse', 'HEAD')).trim();
			if (expected !== undefined && expected !== ((await working(id))?.revision ?? base))
				throw new Error('Another edit changed the working copy. Read it again before staging.');
			const revision = randomUUID();
			const work: PageWork = {
				base,
				revision,
				html,
				message: subject,
				updated: new Date().toISOString(),
				reportedBy
			};
			const temp = join(path, `.working-${revision}`);
			try {
				await writeFile(temp, JSON.stringify(work), { flag: 'wx', mode: 0o600 });
				await rename(temp, join(path, 'working.json'));
			} finally {
				await rm(temp, { force: true });
			}
			return {
				id,
				name: source.name,
				kind: 'page',
				revision,
				pending: html !== (await git(path, 'show', 'HEAD:index.html'))
			};
		});
	}

	/** Read uncommitted HTML, or nothing when the working copy matches the latest commit. */
	async function working(id: string) {
		const path = await directory(id);
		if (!path) return;
		const work = await readWork(path);
		if (!work) return;
		const html = await git(path, 'show', 'HEAD:index.html');
		return work.html === html ? undefined : work;
	}

	/** Commit only the working revision the operator reviewed. No remote action is taken. */
	async function commitWorking(id: string, revision: string, message?: unknown) {
		return serial(id, async () => {
			if (publishing.has(id)) throw new Error('A GitLab action is running for this Page.');
			const path = await directory(id);
			if (!path) throw new Error('Page not found.');
			await editable(path);
			const work = await working(id);
			const head = (await git(path, 'rev-parse', 'HEAD')).trim();
			if (!work || work.revision !== revision || work.base !== head)
				throw new Error('The working copy changed. Review it again before committing.');
			const subject = artifactCommitMessage(message ?? work.message, 'Update Page');
			await writeFile(join(path, 'index.html'), work.html, { mode: 0o600 });
			await git(path, 'add', '--', 'index.html');
			await git(path, 'commit', '--quiet', '--no-gpg-sign', '-m', subject, '--', 'index.html');
			return { commit: (await git(path, 'rev-parse', 'HEAD')).trim() };
		});
	}

	/** Discard only the reviewed revision; another writer wins over an old discard request. */
	async function discardWorking(id: string, revision: string) {
		const previewed = await working(id);
		if (!previewed || previewed.revision !== revision)
			throw new Error('The working copy changed. Review it again before discarding.');
		const committed = await preview(id);
		if (!committed || committed.selected !== previewed.base)
			throw new Error('The committed Page changed. Review it again before discarding.');
		await stage(id, committed.html, undefined, revision);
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
			const pending = await working(entry.name);
			const first = await git(path, 'log', '--reverse', '--format=%cI', 'HEAD').catch(() => '');
			const created = first.split('\n')[0]?.trim() || updated;
			pages.push({
				id: entry.name,
				name: source.name,
				kind: source.kind,
				session: source.session,
				description: source.description,
				origin: source.origin,
				installedRelease: source.installedRelease,
				marketplace: source.marketplace,
				sourceLink: source.sourceLink,
				shareTag: source.shareTag,
				workingUpdated: pending?.updated,
				workingAgent: pending?.reportedBy,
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
		values: Pick<
			PageSource,
			'origin' | 'marketplace' | 'shareTag' | 'sourceLink' | 'installedRelease'
		>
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
		release?: { tag: string; sourceCommit: string }
	) {
		const clean = artifactDescription(description);
		const created = await create(name, html);
		if (clean) await describe(created.id, clean);
		const snapshot = release ? await preview(created.id) : undefined;
		await links(created.id, {
			origin,
			...(release && snapshot
				? { installedRelease: { ...release, commit: snapshot.selected } }
				: {})
		});
		return created;
	}

	/** Import a new Page fork and remove only its newly allocated local files if import fails. */
	async function installFork(input: {
		name: string;
		html: string;
		description?: string;
		origin: PageForgeLink;
		fork: PageForgeLink;
		remote: string;
		link: SourceLink;
		expectedCommit: string;
		preview: Buffer;
	}) {
		const page = await create(input.name, input.html);
		try {
			if (input.description) await describe(page.id, input.description);
			await attachFork(page.id, input.remote, input.link, input.expectedCommit);
			await replacePreview(page.id, input.preview);
			await links(page.id, { origin: input.origin, marketplace: input.fork });
			return page;
		} catch (cause) {
			const path = await directory(page.id);
			if (path) await rm(path, { recursive: true, force: true });
			throw cause;
		}
	}

	/** Install a fork with its full Git history and keep the working branch as the push target. */
	async function attachFork(id: string, remote: string, link: SourceLink, expectedCommit: string) {
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		await fetchArtifactFork(join(path, '.git'), remote, artifactBranch(link.branch));
		const commit = (await git(path, 'rev-parse', 'FETCH_HEAD^{commit}')).trim();
		if (commit !== expectedCommit)
			throw new Error('The fork does not match the selected Marketplace version.');
		const html = await git(path, 'show', `${commit}:index.html`);
		if (Buffer.byteLength(html) > MAX_ARTIFACT) throw new Error('The forked Page is too large.');
		// Do not check out arbitrary files from the fork onto the host.
		await git(path, 'update-ref', 'refs/heads/main', commit);
		await writeFile(join(path, 'index.html'), html, { mode: 0o600 });
		await links(id, { sourceLink: { ...link, pushed: commit } });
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
	async function publication(id: string, description: string, revision?: string) {
		const path = await directory(id);
		if (!path) throw new Error('Page not found.');
		const selected = revision ? { selected: revision } : await preview(id);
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
			const page = await connectOrigin(id, path, await metadata(path));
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

	/** Tag the current saved Page, or publish a previously tagged version. */
	async function version(id: string, tag?: string) {
		if (publishing.has(id)) throw new Error('Another GitLab action is running for this Page.');
		publishing.add(id);
		try {
			await queues.get(id);
			if (await working(id))
				throw new Error('Commit the working copy before saving or publishing a version.');
			const path = await directory(id);
			if (!path) throw new Error('Page not found.');
			const page = await connectOrigin(id, path, await metadata(path));
			const description = artifactDescription(page.description) ?? '';
			if (tag && description.length < 20)
				throw new Error('Describe what the Page is for in at least 20 characters.');
			const commit = (await git(path, 'rev-parse', 'HEAD')).trim();
			const versionCommit =
				!tag && page.sourceLink ? await publication(id, description, commit) : undefined;
			return await artifactVersion(
				{
					name: page.name,
					commit,
					repo: join(path, '.git'),
					link: page.sourceLink,
					options: { slug: '', visibility: 'private' },
					save: (sourceLink) => links(id, { sourceLink })
				},
				tag,
				description,
				versionCommit
			);
		} finally {
			publishing.delete(id);
		}
	}

	return {
		installFork,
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
		version,
		remove,
		replacePreview,
		stage,
		working,
		commitWorking,
		discardWorking
	};
}

export const pageLibrary = createPageLibrary();

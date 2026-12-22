import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPageLibrary } from './pages';

let root: string;
let sessions: string;
let library: string;

/** Write an Agent Page under a scratch directory. */
async function writePage(scratch: string, name: string, html: string) {
	const path = join(sessions, scratch, 'artifacts', name, 'index.html');
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, html);
	return path;
}

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'devharbour-pages-'));
	sessions = join(root, 'agent');
	library = join(root, 'library');
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

describe('Page library', () => {
	it('imports Pages across sessions without conflating same-named Pages', async () => {
		await writePage(randomUUID(), 'map', '<p>One</p>');
		await writePage(randomUUID(), 'map', '<p>Two</p>');
		const pages = createPageLibrary(library, sessions);
		await pages.discover();
		const entries = await pages.list();
		expect(entries.map(({ name }) => name)).toEqual(['map', 'map']);
		expect(new Set(entries.map(({ id }) => id)).size).toBe(2);
	});

	it('keeps old versions and the Agent link after scratch removal and restart', async () => {
		const scratch = randomUUID();
		const path = await writePage(scratch, 'status', '<p>One</p>');
		const pages = createPageLibrary(library, sessions);
		await pages.discover();
		const [first] = await pages.list();
		await writeFile(path, '<p>Two</p>');
		await pages.capture(scratch, 'ses_test');
		await pages.discover();
		await rm(sessions, { recursive: true });
		const reopened = createPageLibrary(library, sessions);
		expect((await reopened.list())[0].session).toBe('ses_test');
		const current = await reopened.preview(first.id);
		expect(current?.html).toBe('<p>Two</p>');
		expect(current?.versions).toHaveLength(2);
		expect((await reopened.preview(first.id, first.commit))?.html).toBe('<p>One</p>');
		expect(await reopened.preview(first.id, 'HEAD~1')).toBeUndefined();
	});

	it('skips linked scratch folders and HTML files', async () => {
		const real = randomUUID();
		const path = await writePage(real, 'only', '<p>Page</p>');
		await symlink(join(sessions, real), join(sessions, randomUUID()));
		await symlink(path, join(sessions, real, 'artifacts', 'linked.html'));
		const pages = createPageLibrary(library, sessions);
		await pages.discover();
		expect((await pages.list()).map(({ name }) => name)).toEqual(['only']);
		expect(await pages.preview('../agent')).toBeUndefined();
	});
});

it('records the agent-provided subject and body in Page history', async () => {
	const { mkdtemp, rm } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const { execFileSync } = await import('node:child_process');
	const path = await mkdtemp(join(tmpdir(), 'page-message-'));
	try {
		const library = createPageLibrary(path, join(path, 'sessions'));
		const page = await library.create('Message test', '<p>Before</p>');
		const message = 'Explain the change\n\nPreserve the reasoning in Git.';
		const { revision } = await library.stage(page.id, '<p>After</p>', message);
		const { commit } = await library.commitWorking(page.id, revision);
		expect(
			execFileSync('git', ['-C', join(path, page.id), 'show', '-s', '--format=%B', commit], {
				encoding: 'utf8'
			}).trim()
		).toBe(message);
		await expect(library.stage(page.id, '<p>No</p>', '\x00')).rejects.toThrow('commit message');
	} finally {
		await rm(path, { recursive: true, force: true });
	}
});

it('retains edits across restart and commits only the reviewed working revision', async () => {
	const scratch = randomUUID();
	const file = await writePage(scratch, 'map', '<p>Original</p>');
	const pages = createPageLibrary(library, sessions);
	await pages.discover();
	const [page] = await pages.list();
	const stale = await pages.stage(page.id, '<p>First</p>');
	const latest = await pages.stage(page.id, '<p>Second</p>');
	const reopened = createPageLibrary(library, sessions);
	expect((await reopened.list())[0]).toMatchObject({
		commit: page.commit,
		workingUpdated: expect.any(String)
	});
	expect(await reopened.preview(page.id)).toMatchObject({
		selected: page.commit,
		html: '<p>Original</p>'
	});
	expect(await reopened.working(page.id)).toMatchObject({
		revision: latest.revision,
		html: '<p>Second</p>'
	});
	await expect(reopened.commitWorking(page.id, stale.revision)).rejects.toThrow('Review it again');
	await expect(reopened.version(page.id)).rejects.toThrow('Commit the working copy');
	await reopened.commitWorking(page.id, latest.revision);
	await writeFile(file, '<p>Stale scratch edit</p>');
	await reopened.discover();
	expect(await reopened.preview(page.id)).toMatchObject({ html: '<p>Second</p>' });
	expect(await reopened.working(page.id)).toBeUndefined();
	expect(await reopened.preview(page.id, page.commit)).toMatchObject({ html: '<p>Original</p>' });
});

it('does not stage edits on installed Pages without an editable source', async () => {
	const pages = createPageLibrary(library, sessions);
	const page = await pages.install('Imported', '<p>Original</p>', undefined, {
		projectId: 1,
		path: 'another-team/page',
		webUrl: 'https://gitlab.example/another-team/page'
	});
	await expect(pages.stage(page.id, '<p>New</p>')).rejects.toThrow('Fork it to edit');
	expect(await pages.working(page.id)).toBeUndefined();
});

it('only discards the latest reviewed Page revision and preserves Git history', async () => {
	const pages = createPageLibrary(library, sessions);
	const page = await pages.create('Discard test', '<p>Original</p>');
	const old = await pages.stage(page.id, '<p>First</p>');
	const newer = await pages.stage(page.id, '<p>Second</p>');
	await expect(pages.discardWorking(page.id, old.revision)).rejects.toThrow('Review it again');
	await expect(pages.stage(page.id, '<p>Stale agent</p>', undefined, old.revision)).rejects.toThrow(
		'Read it again'
	);
	await pages.discardWorking(page.id, newer.revision);
	expect(await pages.working(page.id)).toBeUndefined();
	expect(await pages.preview(page.id)).toMatchObject({
		html: '<p>Original</p>',
		versions: [expect.any(Object)]
	});
});

it('keeps the installed Marketplace tag and remote commit with its local snapshot', async () => {
	const pages = createPageLibrary(library, sessions);
	const sourceCommit = 'a'.repeat(40);
	const origin = { projectId: 17, path: 'group/page', webUrl: 'https://gitlab.example/group/page' };
	const page = await pages.install('Imported', '<p>Published content</p>', undefined, origin, {
		tag: 'v3',
		sourceCommit
	});
	const [record] = await createPageLibrary(library, sessions).list();
	expect(record.id).toBe(page.id);
	expect(record.installedRelease).toEqual({ tag: 'v3', sourceCommit, commit: record.commit });
	expect(record.commit).not.toBe(sourceCommit);
	expect(record.sourceLink).toBeUndefined();
});

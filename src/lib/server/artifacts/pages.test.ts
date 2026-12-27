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
		const { commit } = await library.update(page.id, '<p>After</p>', message);
		expect(
			execFileSync('git', ['-C', join(path, page.id), 'show', '-s', '--format=%B', commit], {
				encoding: 'utf8'
			}).trim()
		).toBe(message);
		await expect(library.update(page.id, '<p>No</p>', '\x00')).rejects.toThrow('commit message');
	} finally {
		await rm(path, { recursive: true, force: true });
	}
});

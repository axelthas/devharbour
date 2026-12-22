import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPageLibrary } from './pages';
import { forgetOriginAccess } from './ownership.js';

const { forge, origins, backups } = vi.hoisted(() => ({
	forge: { status: vi.fn(), canContribute: vi.fn() },
	origins: vi.fn(),
	backups: vi.fn()
}));
vi.mock('./marketplace.js', () => ({ marketplace: forge, MarketplaceError: Error }));
vi.mock('./sourceBackup.js', async (original) => ({
	...(await original<typeof import('./sourceBackup.js')>()),
	originSource: origins,
	backupSource: backups
}));

/** Run Git in a Page repository with a fixed identity. */
function git(cwd: string, ...args: string[]) {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: {
			PATH: process.env.PATH,
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_AUTHOR_NAME: 'Origin',
			GIT_AUTHOR_EMAIL: 'origin@example.com',
			GIT_COMMITTER_NAME: 'Origin',
			GIT_COMMITTER_EMAIL: 'origin@example.com'
		}
	}).trim();
}

/** Write an origin branch head with an unrelated history and the given Page HTML. */
function originHead(path: string, html: string) {
	const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, input: html })
		.toString()
		.trim();
	const tree = execFileSync('git', ['mktree'], {
		cwd: path,
		input: `100644 blob ${blob}\tindex.html\n`
	})
		.toString()
		.trim();
	return git(path, 'commit-tree', tree, '-m', 'Origin version');
}

const link = {
	projectId: 90406614,
	path: 'TernDev/sandbox/axel/brimis-big-catch',
	host: 'gitlab.com',
	branch: 'main'
};
const options = { slug: 'brimis-big-catch', visibility: 'private' as const };

let root: string;
const origin = {
	projectId: 90406614,
	path: 'TernDev/sandbox/axel/brimis-big-catch',
	webUrl: 'https://gitlab.com/TernDev/sandbox/axel/brimis-big-catch'
};

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'devharbour-owned-pages-'));
	vi.resetAllMocks();
	forgetOriginAccess();
	forge.status.mockResolvedValue({ source: { host: 'gitlab.com' }, hasToken: true });
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

it('stages and commits edits on a Page installed from an owned project', async () => {
	forge.canContribute.mockResolvedValue(true);
	const pages = createPageLibrary(join(root, 'library'), join(root, 'agent'));
	const page = await pages.install('Brimis Big Catch', '<p>Original</p>', undefined, origin);
	const work = await pages.stage(page.id, '<p>Easier start</p>');
	expect(await pages.working(page.id)).toMatchObject({ html: '<p>Easier start</p>' });
	await pages.commitWorking(page.id, work.revision, 'Make the start easier');
	expect(await pages.preview(page.id)).toMatchObject({ html: '<p>Easier start</p>' });
});

it('keeps a Page installed from a project without contributor access read-only', async () => {
	forge.canContribute.mockResolvedValue(false);
	const pages = createPageLibrary(join(root, 'library'), join(root, 'agent'));
	const page = await pages.install('Brimis Big Catch', '<p>Original</p>', undefined, origin);
	await expect(pages.stage(page.id, '<p>New</p>')).rejects.toThrow('Fork it to edit');
});

it('connects an owned Page on top of its origin branch and keeps local history', async () => {
	forge.canContribute.mockResolvedValue(true);
	const library = join(root, 'library');
	const pages = createPageLibrary(library, join(root, 'agent'));
	const page = await pages.install('Brimis Big Catch', '<p>Original</p>', undefined, origin);
	const work = await pages.stage(page.id, '<p>Easier start</p>');
	await pages.commitWorking(page.id, work.revision, 'Make the start easier');
	const path = join(library, page.id);
	const local = git(path, 'rev-parse', 'HEAD');
	const head = originHead(path, '<p>Original</p>');
	origins.mockResolvedValue({ link, head });
	await pages.backup(page.id, options);
	const merged = git(path, 'rev-parse', 'HEAD');
	expect(git(path, 'rev-list', '--parents', '-n', '1', merged).split(' ').slice(1)).toEqual([
		head,
		local
	]);
	expect(git(path, 'show', `${merged}:index.html`)).toBe('<p>Easier start</p>');
	expect(backups).toHaveBeenCalledWith(expect.objectContaining({ commit: merged, link }));
	expect((await pages.list()).find((item) => item.id === page.id)?.sourceLink).toEqual(link);
});

it('refuses to connect when the origin Page changed after the install', async () => {
	forge.canContribute.mockResolvedValue(true);
	const library = join(root, 'library');
	const pages = createPageLibrary(library, join(root, 'agent'));
	const page = await pages.install('Brimis Big Catch', '<p>Original</p>', undefined, origin);
	const path = join(library, page.id);
	const local = git(path, 'rev-parse', 'HEAD');
	origins.mockResolvedValue({ link, head: originHead(path, '<p>Changed upstream</p>') });
	await expect(pages.backup(page.id, options)).rejects.toThrow('source project changed');
	expect(git(path, 'rev-parse', 'HEAD')).toBe(local);
	expect(backups).not.toHaveBeenCalled();
	expect((await pages.list()).find((item) => item.id === page.id)?.sourceLink).toBeUndefined();
});

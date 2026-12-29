import { execFileSync } from 'node:child_process';
import {
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	checkoutLocation,
	createHostCheckout,
	importHostRelease,
	syncHostCheckout,
	verifyCheckoutPath,
	withHostRepository
} from './hostCheckout';

const scratch: string[] = [];
const id = 'a'.repeat(64);

/** Run Git on isolated fixture repositories only. */
function git(cwd: string, ...args: string[]) {
	return execFileSync(
		'git',
		['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
		{
			cwd,
			encoding: 'utf8'
		}
	).trim();
}

/** Create an isolated source repository with a two-commit history. */
async function fixture() {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'artifact-host-checkout-')));
	scratch.push(root);
	const repo = join(root, 'library');
	await mkdir(repo);
	git(repo, 'init', '--quiet', '--template=', '--initial-branch=main');
	await writeFile(join(repo, 'kept.txt'), 'first');
	git(repo, 'add', '.');
	git(repo, 'commit', '-qm', 'First');
	await writeFile(join(repo, 'deleted.txt'), 'second');
	git(repo, 'add', '.');
	git(repo, 'commit', '-qm', 'Second');
	const commit = git(repo, 'rev-parse', 'HEAD');
	const branch = 'working-copy';
	const path = checkoutLocation(root, id, 'Weather App', branch);
	return { root, repo, commit, branch, path };
}

afterEach(async () => {
	for (const root of scratch.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('artifact host checkout', () => {
	it('creates a clean independent checkout with real history and no origin', async () => {
		const app = await fixture();
		await createHostCheckout(app);
		await verifyCheckoutPath(app.root, app.path);
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(app.commit);
		expect(git(app.path, 'log', '-2', '--format=%s')).toBe('Second\nFirst');
		expect(git(app.path, 'remote')).toBe('');
		expect(git(app.path, 'status', '--porcelain')).toBe('');
		await expect(lstat(join(app.path, '.git/objects/info/alternates'))).rejects.toMatchObject({
			code: 'ENOENT'
		});
	});

	it('preserves uncommitted edits and deletions from a complete legacy snapshot', async () => {
		const app = await fixture();
		await createHostCheckout({
			...app,
			populate: (path) => writeFile(join(path, 'kept.txt'), 'edit')
		});
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(app.commit);
		expect(git(app.path, 'diff', '--name-status')).toBe('D\tdeleted.txt\nM\tkept.txt');
		await expect(createHostCheckout(app)).rejects.toMatchObject({ code: 'EEXIST' });
		expect(git(app.path, 'diff', '--name-status')).toContain('kept.txt');
	});

	it('recovers the original commits and messages without replacing pending edits', async () => {
		const app = await fixture();
		await createHostCheckout(app);
		git(app.path, 'pack-refs', '--all');
		await writeFile(join(app.repo, 'saved.txt'), 'saved');
		git(app.repo, 'add', '.');
		git(app.repo, 'commit', '-qm', 'Agent saved the app');
		git(app.repo, 'rm', '-q', 'deleted.txt');
		git(app.repo, 'commit', '-qm', 'Agent removed an obsolete file');
		const commit = git(app.repo, 'rev-parse', 'HEAD');
		await writeFile(join(app.path, 'saved.txt'), 'saved');
		await rm(join(app.path, 'deleted.txt'));
		await writeFile(join(app.path, 'kept.txt'), 'pending edit');
		await writeFile(join(app.path, 'scratch.txt'), 'pending file');
		await syncHostCheckout({ ...app, commit });
		await syncHostCheckout({ ...app, commit });
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(commit);
		expect(git(app.path, 'log', '-3', '--format=%s')).toBe(
			'Agent removed an obsolete file\nAgent saved the app\nSecond'
		);
		expect(git(app.path, 'status', '--porcelain')).toBe('M kept.txt\n?? scratch.txt');
		expect(await readFile(join(app.path, 'kept.txt'), 'utf8')).toBe('pending edit');
		expect(git(app.path, 'remote')).toBe('');
	});

	it('leaves staged edits and divergent local commits alone', async () => {
		const app = await fixture();
		await createHostCheckout(app);
		git(app.repo, 'commit', '-qm', 'Agent change', '--allow-empty');
		const commit = git(app.repo, 'rev-parse', 'HEAD');
		await writeFile(join(app.path, 'kept.txt'), 'staged by operator');
		git(app.path, 'add', 'kept.txt');
		await syncHostCheckout({ ...app, commit });
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(app.commit);
		expect(git(app.path, 'show', ':kept.txt')).toBe('staged by operator');
		git(app.path, 'commit', '-qm', 'Operator change');
		const local = git(app.path, 'rev-parse', 'HEAD');
		await syncHostCheckout({ ...app, commit });
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(local);
		expect(git(app.path, 'status', '--porcelain')).toBe('');
	});

	it('does not follow checkout Git config or replace an active index lock', async () => {
		const app = await fixture();
		await createHostCheckout(app);
		git(app.repo, 'commit', '-qm', 'Saved', '--allow-empty');
		const commit = git(app.repo, 'rev-parse', 'HEAD');
		const indexLock = join(app.path, '.git/index.lock');
		await writeFile(indexLock, 'operator lock');
		await syncHostCheckout({ ...app, commit });
		expect(await readFile(indexLock, 'utf8')).toBe('operator lock');
		await rm(indexLock);
		const config = join(app.path, '.git/config');
		const originalConfig = await readFile(config, 'utf8');
		await writeFile(config, 'This is deliberately not valid Git config');
		await syncHostCheckout({ ...app, commit });
		await writeFile(config, originalConfig);
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(commit);
	});

	it('keeps the scaffold on main when creating or reopening a working copy', async () => {
		const app = await fixture();
		const scaffold = git(app.repo, 'rev-parse', 'HEAD^');
		await createHostCheckout({ ...app, scaffold });
		expect(git(app.path, 'branch', '--show-current')).toBe('working-copy');
		expect(git(app.path, 'rev-parse', 'main')).toBe(scaffold);
		expect(git(app.path, 'merge-base', 'main', 'working-copy')).toBe(scaffold);
		expect(git(app.path, 'rev-parse', 'refs/tags/initial-scaffold')).toBe(scaffold);
		git(app.path, 'tag', '-d', 'initial-scaffold');
		git(app.path, 'branch', '-D', 'main');
		await syncHostCheckout({ ...app, scaffold, refsOnly: true });
		expect(git(app.path, 'rev-parse', 'refs/tags/initial-scaffold')).toBe(scaffold);
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(app.commit);
		expect(git(app.path, 'rev-parse', 'main')).toBe(scaffold);
		git(app.path, 'branch', '-f', 'main', app.commit);
		git(app.path, 'pack-refs', '--all');
		await syncHostCheckout({ ...app, scaffold });
		expect(git(app.path, 'rev-parse', 'main')).toBe(app.commit);
	});

	it('keeps draft objects on the host until explicitly pinning a release', async () => {
		const app = await fixture();
		const library = join(app.repo, '.git');
		await createHostCheckout({ ...app, repo: library });
		const commit = await withHostRepository([app], library, async (repo, [head]) => {
			const tree = git(repo, 'rev-parse', `${head}^{tree}`);
			const saved = git(repo, 'commit-tree', tree, '-p', head, '-m', 'Agent commit');
			expect(await syncHostCheckout({ ...app, repo, commit: saved, expectedParent: head })).toBe(
				true
			);
			return saved;
		});
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(commit);
		expect(git(app.path, 'log', '-1', '--format=%s')).toBe('Agent commit');
		expect(git(app.repo, 'rev-parse', 'HEAD')).toBe(app.commit);
		expect(git(app.repo, 'rev-list', '--all')).not.toContain(commit);
		const remote = join(app.root, 'backup.git');
		git(app.root, 'init', '--bare', remote);
		await withHostRepository([app], library, async (repo, [head]) => {
			git(repo, 'push', remote, `${head}:refs/heads/working-copy`);
		});
		expect(git(remote, 'rev-parse', 'refs/heads/working-copy')).toBe(commit);
		expect(git(app.repo, 'rev-list', '--all')).not.toContain(commit);
		await withHostRepository([app], library, async (repo, [head]) => {
			expect(head).toBe(commit);
			await importHostRelease(library, repo, head);
		});
		expect(git(app.repo, 'rev-parse', `refs/devharbour/versions/${commit}`)).toBe(commit);
		expect(git(app.repo, 'rev-parse', 'HEAD')).toBe(app.commit);
	});

	it('preserves the shallow parent boundary when saving in an imported checkout', async () => {
		const app = await fixture();
		const library = join(app.root, 'shallow.git');
		git(app.root, 'clone', '--bare', '--depth=1', `file://${app.repo}`, library);
		await createHostCheckout({ ...app, repo: library });
		expect(git(app.path, 'rev-parse', '--is-shallow-repository')).toBe('true');
		const saved = await withHostRepository([app], library, async (repo, [head]) => {
			const tree = git(repo, 'rev-parse', `${head}^{tree}`);
			const commit = git(repo, 'commit-tree', tree, '-p', head, '-m', 'New draft on shallow base');
			expect(await syncHostCheckout({ ...app, repo, commit, expectedParent: head })).toBe(true);
			return commit;
		});
		expect(git(app.path, 'rev-parse', 'HEAD')).toBe(saved);
		expect(git(app.path, 'rev-list', '--count', 'HEAD')).toBe('2');
	});

	it('rejects symlinked managed parents', async () => {
		const app = await fixture();
		await symlink(app.repo, join(app.root, 'artifacts'));
		await expect(createHostCheckout(app)).rejects.toThrow('owned directory');
		expect(git(app.repo, 'status', '--porcelain')).toBe('');
		expect(dirname(app.path)).toContain('working-copy');
	});
});

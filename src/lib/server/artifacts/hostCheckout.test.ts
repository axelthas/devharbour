import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkoutLocation, createHostCheckout, verifyCheckoutPath } from './hostCheckout';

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

	it('rejects symlinked managed parents', async () => {
		const app = await fixture();
		await symlink(app.repo, join(app.root, 'artifacts'));
		await expect(createHostCheckout(app)).rejects.toThrow('owned directory');
		expect(git(app.repo, 'status', '--porcelain')).toBe('');
		expect(dirname(app.path)).toContain('working-copy');
	});
});

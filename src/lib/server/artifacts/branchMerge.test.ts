import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeBranch } from './branchMerge';

let dir: string;
let repo: string;
const env = {
	PATH: process.env.PATH,
	GIT_CONFIG_GLOBAL: '/dev/null',
	GIT_CONFIG_NOSYSTEM: '1',
	GIT_AUTHOR_NAME: 'Test',
	GIT_AUTHOR_EMAIL: 'test@localhost',
	GIT_COMMITTER_NAME: 'Test',
	GIT_COMMITTER_EMAIL: 'test@localhost'
};
const git = (...args: string[]) =>
	execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();

/** Write files, commit them on the current branch and return the commit. */
function commit(files: Record<string, string>, message: string) {
	for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
	git('add', '--all');
	git('commit', '--quiet', '-m', message);
	return git('rev-parse', 'HEAD');
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'branch-merge-'));
	repo = join(dir, '.git');
	git('init', '--quiet', '--initial-branch=master');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('mergeBranch', () => {
	it('moves the default branch forward when it did not change', async () => {
		const tip = commit({ 'a.txt': 'one\n' }, 'v1');
		const head = commit({ 'a.txt': 'two\n' }, 'branch work');
		const input = { head, branch: 'work', target: 'master' };
		expect(await mergeBranch(repo, { ...input, tip })).toEqual({
			commit: head,
			kind: 'fast-forward'
		});
		expect(await mergeBranch(repo, input)).toEqual({ commit: head, kind: 'fast-forward' });
	});

	it('merges changes to different files and reports a merged branch', async () => {
		commit({ 'a.txt': 'one\n', 'b.txt': 'one\n' }, 'v1');
		git('switch', '--quiet', '-c', 'work');
		const head = commit({ 'a.txt': 'branch\n' }, 'branch work');
		git('switch', '--quiet', 'master');
		const tip = commit({ 'b.txt': 'master\n' }, 'v2');
		const result = await mergeBranch(repo, { tip, head, branch: 'work', target: 'master' });
		if (!('commit' in result)) throw new Error('Expected a merge commit.');
		expect(result.kind).toBe('merged');
		expect(git('rev-parse', `${result.commit}^1`, `${result.commit}^2`).split('\n')).toEqual([
			tip,
			head
		]);
		expect(git('show', `${result.commit}:a.txt`)).toBe('branch');
		expect(git('show', `${result.commit}:b.txt`)).toBe('master');
		expect(
			await mergeBranch(repo, { tip: result.commit, head, branch: 'work', target: 'master' })
		).toEqual({ commit: result.commit, kind: 'already-merged' });
	});

	it('lists the conflicting files and changes nothing', async () => {
		commit({ 'a.txt': 'one\n', 'b.txt': 'one\n' }, 'v1');
		git('switch', '--quiet', '-c', 'work');
		const head = commit({ 'a.txt': 'branch\n', 'b.txt': 'branch\n' }, 'branch work');
		git('switch', '--quiet', 'master');
		const tip = commit({ 'a.txt': 'master\n' }, 'v2');
		const input = { tip, head, branch: 'work', target: 'master' };
		expect(await mergeBranch(repo, input)).toEqual({ conflict: ['a.txt'] });
		expect(git('rev-parse', 'master')).toBe(tip);
	});

	it('overwrites with the branch files and keeps both histories', async () => {
		commit({ 'a.txt': 'one\n' }, 'v1');
		git('switch', '--quiet', '-c', 'work');
		const head = commit({ 'a.txt': 'branch\n' }, 'branch work');
		git('switch', '--quiet', 'master');
		const tip = commit({ 'a.txt': 'master\n', 'c.txt': 'master only\n' }, 'v2');
		const result = await mergeBranch(repo, {
			tip,
			head,
			branch: 'work',
			target: 'master',
			overwrite: true
		});
		if (!('commit' in result)) throw new Error('Expected a merge commit.');
		expect(result.kind).toBe('overwrite');
		expect(git('rev-parse', `${result.commit}^{tree}`)).toBe(git('rev-parse', `${head}^{tree}`));
		expect(git('merge-base', '--is-ancestor', tip, result.commit)).toBe('');
	});
});

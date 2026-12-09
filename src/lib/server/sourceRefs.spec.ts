import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isSafeRef, readSourceRefs } from './sourceRefs';

const dirs: string[] = [];

/** Run git in a fixture repository with a fixed identity and commit date. */
function git(cwd: string, args: string[], date = '2026-01-01T00:00:00Z') {
	execFileSync('git', args, {
		cwd,
		stdio: 'pipe',
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'fixture',
			GIT_AUTHOR_EMAIL: 'fixture@example.com',
			GIT_COMMITTER_NAME: 'fixture',
			GIT_COMMITTER_EMAIL: 'fixture@example.com',
			GIT_AUTHOR_DATE: date,
			GIT_COMMITTER_DATE: date
		}
	});
}

/** Create an origin with three branches of different dates and one tag. */
function origin() {
	const root = mkdtempSync(join(tmpdir(), 'devharbour-source-refs-'));
	dirs.push(root);
	const repo = join(root, 'origin');
	execFileSync('git', ['init', '--quiet', '--initial-branch=main', repo]);
	const commit = (name: string, date: string) => {
		writeFileSync(join(repo, 'file'), name);
		git(repo, ['add', 'file']);
		git(repo, ['commit', '--quiet', '-m', name], date);
	};
	commit('first', '2026-01-01T00:00:00Z');
	git(repo, ['tag', 'v1.0.0']);
	git(repo, ['checkout', '--quiet', '-b', 'feat/older']);
	commit('older', '2026-02-01T00:00:00Z');
	git(repo, ['checkout', '--quiet', '-b', 'feat/newest']);
	commit('newest', '2026-03-01T00:00:00Z');
	return { root, url: `file://${repo}` };
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('source refs', () => {
	it('lists the branches newest first with their dates, and the tags', async () => {
		const { root, url } = origin();
		const result = await readSourceRefs(join(root, 'mirror.git'), Date.now(), url);
		expect(result.branches).toEqual(['feat/newest', 'feat/older', 'main']);
		expect(result.tags).toEqual(['v1.0.0']);
		expect(result.refs?.local[0].date).toBe('2026-03-01T00:00:00.000Z');
		expect(result.refs?.remote).toEqual([]);
		expect(result.refs?.lastFetchedAt).toBeTruthy();
	});

	it('returns the earlier refs when a later fetch fails', async () => {
		const { root, url } = origin();
		const mirror = join(root, 'mirror.git');
		await readSourceRefs(mirror, Date.now(), url);
		const later = Date.now() + 60 * 60_000;
		const result = await readSourceRefs(mirror, later, `file://${join(root, 'absent')}`);
		expect(result.branches).toContain('main');
	});

	it('fails when the first fetch fails', async () => {
		const { root } = origin();
		await expect(
			readSourceRefs(join(root, 'mirror.git'), Date.now(), `file://${join(root, 'absent')}`)
		).rejects.toThrow();
	});

	it('accepts branches, tags and commits and rejects options and expressions', () => {
		for (const name of ['main', 'feat/x-1', 'v1.2.3', 'a'.repeat(40)])
			expect(isSafeRef(name)).toBe(true);
		for (const name of ['', '-x', 'a..b', 'a b', 'a~1', 'a^', 'a:b'])
			expect(isSafeRef(name)).toBe(false);
	});
});

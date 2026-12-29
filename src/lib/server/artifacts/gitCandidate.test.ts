import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { artifactRemote, newestAppTag, reviewAppCommit } from './gitCandidate';

const template = { packageJson: Buffer.from('{"name":"sample"}'), packageLock: Buffer.from('{}') };
let directory: string;

/** Run fixture Git commands without reading operator Git settings. */
function git(...args: string[]) {
	return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
		cwd: directory,
		encoding: 'utf8',
		env: {
			PATH: process.env.PATH,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_AUTHOR_NAME: 'Test',
			GIT_AUTHOR_EMAIL: 'test@localhost',
			GIT_COMMITTER_NAME: 'Test',
			GIT_COMMITTER_EMAIL: 'test@localhost'
		}
	}).trim();
}

/** Create a fresh Git revision of the fixture. */
function commit() {
	git('add', '--all');
	git('commit', '--quiet', '-m', 'Record app');
	return git('rev-parse', 'HEAD');
}

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), 'devharbour-app-review-'));
	git('init', '--quiet', '--initial-branch=main', '--object-format=sha1', '--template=');
	await writeFile(join(directory, 'package.json'), template.packageJson);
	await writeFile(join(directory, 'package-lock.json'), template.packageLock);
	await writeFile(
		join(directory, 'devharbour.app.json'),
		'{"kind":"webapp","templateVersion":1,"needs":[]}'
	);
});

afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

describe('web app Git review', () => {
	it('normalizes the supported Git URLs without exposing credentials', () => {
		expect(artifactRemote('git@gitlab.example:tools/probe.git')).toBe(
			'ssh://git@gitlab.example/tools/probe.git'
		);
		expect(artifactRemote('https://gitlab.example/tools/probe.git')).toBe(
			'https://gitlab.example/tools/probe.git'
		);
	});

	it('accepts dashes in hosts, groups and repository names', () => {
		expect(artifactRemote('git@gitlab.com:TernDev/sandbox/axel/polaris-flight-board.git')).toBe(
			'ssh://git@gitlab.com/TernDev/sandbox/axel/polaris-flight-board.git'
		);
		expect(artifactRemote('ssh://git@git-lab.example/dev-tools/flight-board.git')).toBe(
			'ssh://git@git-lab.example/dev-tools/flight-board.git'
		);
		expect(artifactRemote('https://gitlab.com/TernDev/sandbox/axel/polaris-flight-board.git')).toBe(
			'https://gitlab.com/TernDev/sandbox/axel/polaris-flight-board.git'
		);
	});

	it.each([
		'-uhttps://gitlab.example/a.git',
		'https://gitlab.example/a\u0000.git',
		'https://gitlab.example/a b.git',
		'https://gitlab.example/a\\b.git'
	])('still rejects option-like, spaced, control-character and backslash input: %j', (url) => {
		expect(() => artifactRemote(url)).toThrow();
	});

	it.each([
		'file:///tmp/app',
		'ext::git',
		'https://token@gitlab.example/app',
		'https://gitlab.example/app?token=a',
		'https://gitlab.example/%2fapp'
	])('rejects unexpected remotes', (url) => {
		expect(() => artifactRemote(url)).toThrow();
	});

	it('reviews the exact commit independently of the working tree', async () => {
		const revision = commit();
		await writeFile(join(directory, 'devharbour.app.json'), 'broken');
		expect(await reviewAppCommit(join(directory, '.git'), revision, template)).toEqual({
			commit: revision,
			manifest: { kind: 'webapp', templateVersion: 1, needs: [] }
		});
		await expect(reviewAppCommit(join(directory, '.git'), 'HEAD', template)).rejects.toThrow(
			'exact Git commit'
		);
	});

	it('rejects injected package changes and source symlinks', async () => {
		await writeFile(join(directory, 'package.json'), '{"scripts":{"build":"echo unreviewed"}}');
		await expect(reviewAppCommit(join(directory, '.git'), commit(), template)).rejects.toThrow(
			'does not match'
		);
		await writeFile(join(directory, 'package.json'), template.packageJson);
		await symlink('package.json', join(directory, 'redirect'));
		await expect(reviewAppCommit(join(directory, '.git'), commit(), template)).rejects.toThrow(
			'reserved path'
		);
	});
});

describe('DevHarbour release tags', () => {
	const line = (ref: string) => `${'a'.repeat(40)}\t${ref}`;
	it('compares exact vN tags numerically and ignores peeled and malformed refs', () => {
		const refs = [
			'refs/tags/v9',
			'refs/tags/v10',
			'refs/tags/v20^{}',
			'refs/tags/v2.0',
			'refs/tags/v02',
			'refs/tags/initial-scaffold'
		]
			.map(line)
			.join('\n');
		expect(newestAppTag(refs, 'v2')).toBe('refs/tags/v10');
		expect(newestAppTag(refs, 'refs/tags/v10')).toBeUndefined();
		expect(newestAppTag(refs, 'refs/heads/main')).toBeUndefined();
	});
});

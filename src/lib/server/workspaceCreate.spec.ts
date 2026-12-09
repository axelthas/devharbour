import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	cloneRepository,
	createWorkspace,
	parseRepositoryUrl,
	validName,
	WORKSPACE_MARKER,
	workspaceFolder
} from './workspaceCreate';

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), 'devharbour-ws-'))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('workspace creation', () => {
	it('accepts one safe path segment only', () => {
		for (const name of ['feature-1', 'a', 'My.Work_2']) expect(validName(name)).toBe(true);
		for (const name of ['', '.', '..', '.hidden', 'a/b', 'a b', '-x', 'a.', 'x'.repeat(65), 5])
			expect(validName(name)).toBe(false);
	});

	it('creates a marked folder once', async () => {
		const path = await createWorkspace(root, 'first');
		expect(path).toBe(join(root, 'first'));
		expect(existsSync(join(path, WORKSPACE_MARKER))).toBe(true);
		await expect(createWorkspace(root, 'first')).rejects.toMatchObject({ status: 409 });
		await expect(createWorkspace(root, '../escape')).rejects.toMatchObject({ status: 400 });
	});

	it('accepts only a folder directly below the root', () => {
		expect(workspaceFolder(root, join(root, 'first'))).toBe(join(root, 'first'));
		for (const path of [root, `${root}/a/b`, `${root}/../x`, '/etc', 7])
			expect(() => workspaceFolder(root, path)).toThrow();
	});
});

describe('repository URLs', () => {
	it('reads the kind and the folder name', () => {
		expect(parseRepositoryUrl(' https://github.com/axelthas/devharbour.git ')).toMatchObject({
			kind: 'https',
			name: 'devharbour'
		});
		expect(parseRepositoryUrl('git@gitlab.example.com:group/sub/repo.git')).toMatchObject({
			kind: 'ssh',
			name: 'repo'
		});
		expect(parseRepositoryUrl('ssh://git@host:2222/group/repo')).toMatchObject({
			kind: 'ssh',
			name: 'repo'
		});
	});

	it('refuses options, credentials, other protocols and local paths', () => {
		for (const url of [
			'',
			'--upload-pack=x',
			'https://user:token@host/a/b.git',
			'file:///etc',
			'/tmp/repo',
			'http://host/a/b.git',
			'ext::sh -c x',
			'https://host/',
			'git@host:a b',
			7
		])
			expect(() => parseRepositoryUrl(url)).toThrow();
	});
});

describe('clone', () => {
	it('refuses an SSH URL without an agent and an existing folder', async () => {
		const workspace = await createWorkspace(root, 'first');
		await expect(
			cloneRepository(workspace, 'git@host:group/repo.git', { PATH: process.env.PATH })
		).rejects.toMatchObject({ status: 409 });
		await expect(
			cloneRepository(join(root, 'missing'), 'https://host/a/b.git', {})
		).rejects.toMatchObject({ status: 404 });
	});

	it('removes the partial folder and reports a failed clone without the URL', async () => {
		const workspace = await createWorkspace(root, 'first');
		// Port 1 of the loopback address refuses the connection at once; no network is needed.
		const failure = await cloneRepository(workspace, 'https://127.0.0.1:1/group/repo.git', {
			PATH: process.env.PATH,
			HOME: root
		}).catch((error) => error);
		expect(failure.status).toBe(502);
		expect(failure.message).toMatch(/^The clone failed\./);
		expect(failure.message).not.toContain('127.0.0.1:1/group');
		expect(existsSync(join(workspace, 'repo'))).toBe(false);
		expect(execFileSync('git', ['--version'], { encoding: 'utf8' })).toMatch(/git version/);
	});
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forgetOriginAccess } from './ownership.js';
import { beforeEach, expect, it, vi } from 'vitest';
import {
	artifactVersion,
	backupSource,
	webAppOriginLink,
	type SourceLink
} from './sourceBackup.js';

const { exec, forge } = vi.hoisted(() => ({
	exec: vi.fn(),
	forge: {
		status: vi.fn(),
		ensureProject: vi.fn(),
		sourceProject: vi.fn(),
		checkedRemote: vi.fn(),
		gitEnv: vi.fn(),
		versionFor: vi.fn(),
		canContribute: vi.fn(),
		isPublishedVersion: vi.fn()
	}
}));
vi.mock('node:util', () => ({ promisify: () => exec }));
vi.mock('./marketplace.js', () => ({ marketplace: forge, MarketplaceError: Error }));

const path = 'group/flight-board-app';
const remote = `https://gitlab.example/${path}.git`;
const project = { id: 17, path, httpUrl: remote };
const commit = 'a'.repeat(40);
const link: SourceLink = { projectId: 17, path, host: 'gitlab.example' };

beforeEach(() => {
	vi.resetAllMocks();
	forgetOriginAccess();
	forge.canContribute.mockResolvedValue(true);
	forge.status.mockResolvedValue({ source: { host: 'gitlab.example' }, hasToken: true });
	forge.ensureProject.mockResolvedValue(project);
	forge.sourceProject.mockResolvedValue(project);
	forge.checkedRemote.mockResolvedValue(remote);
	forge.gitEnv.mockResolvedValue({});
});

it('pushes the exact saved head without tags or force and marks it synced only on success', async () => {
	const save = vi.fn();
	const input = {
		name: 'Flight Board',
		commit,
		repo: '/library/app/repo.git',
		options: { slug: '', visibility: 'private' as const },
		save
	};
	exec.mockRejectedValueOnce(new Error('raw error containing credential material'));
	await expect(backupSource(input)).rejects.toThrow(`Could not push to ${path}`);
	expect(save.mock.calls).toEqual([[link]]);
	expect(exec.mock.calls[0][1]).toEqual([
		'--git-dir=/library/app/repo.git',
		'-c',
		'core.hooksPath=/dev/null',
		'-c',
		'http.followRedirects=false',
		'push',
		'--',
		remote,
		`${commit}:refs/heads/main`
	]);
	exec.mockResolvedValueOnce({});
	await backupSource({ ...input, link });
	expect(forge.ensureProject).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ name: 'Flight Board' })
	);
	expect(forge.sourceProject).toHaveBeenCalledWith(link);
	expect(save.mock.calls).toEqual([[link], [{ ...link, pushed: commit }]]);
});

it('keeps the scaffold on GitLab main and pushes original branch commits without moving main', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'artifact-branch-backup-'));
	const local = join(dir, 'local');
	const bare = join(dir, 'remote.git');
	const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
	const command = (...args: string[]) =>
		git('-C', local, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args);
	const pushed = (...args: string[]) => git(`--git-dir=${bare}`, ...args);
	try {
		git('init', '-q', '--initial-branch=main', local);
		git('init', '-q', '--bare', '--initial-branch=main', bare);
		command('commit', '-qm', 'Create DevHarbour web app', '--allow-empty');
		const scaffold = command('rev-parse', 'HEAD');
		command('switch', '-qc', 'working-copy');
		command('commit', '-qm', 'Agent saved SMC', '-m', 'Original commit body', '--allow-empty');
		const first = command('rev-parse', 'HEAD');
		forge.ensureProject.mockResolvedValue({ ...project, empty: true });
		forge.sourceProject.mockResolvedValue({ ...project, empty: false, defaultBranch: 'main' });
		exec.mockImplementation(async (_program: string, args: string[]) => ({
			stdout: git(...args.map((arg) => (arg === remote ? bare : arg)))
		}));
		const input = {
			name: 'SMC',
			commit: first,
			repo: join(local, '.git'),
			options: { slug: '', visibility: 'private' as const },
			save: vi.fn()
		};
		const backedUp = await backupSource({
			...input,
			history: { scaffold, branches: { 'working-copy': first } }
		});
		expect(exec.mock.calls[0][1].at(-1)).toBe(`${scaffold}:refs/heads/main`);
		expect(pushed('rev-parse', 'main')).toBe(scaffold);
		expect(pushed('rev-parse', 'working-copy')).toBe(first);
		expect(pushed('rev-parse', 'refs/tags/initial-scaffold')).toBe(scaffold);
		// Simulate a project backed up before scaffold tagging was added.
		pushed('update-ref', '-d', 'refs/tags/initial-scaffold');
		expect(pushed('merge-base', 'main', 'working-copy')).toBe(scaffold);
		expect(pushed('log', '-1', '--format=%B', 'working-copy')).toBe(
			'Agent saved SMC\n\nOriginal commit body'
		);
		command('commit', '-qm', 'Next agent save', '--allow-empty');
		const next = command('rev-parse', 'HEAD');
		await backupSource({
			...input,
			commit: next,
			link: backedUp,
			history: { scaffold, branches: { 'working-copy': next, experiment: first } }
		});
		expect(pushed('rev-parse', 'main')).toBe(scaffold);
		expect(pushed('rev-parse', 'working-copy')).toBe(next);
		expect(pushed('rev-parse', 'experiment')).toBe(first);
		expect(pushed('rev-parse', 'refs/tags/initial-scaffold')).toBe(scaffold);
		expect(exec.mock.calls[2][1].slice(-2)).toEqual([
			`${next}:refs/heads/working-copy`,
			`${first}:refs/heads/experiment`
		]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

it('pushes the image commit to the version tag without changing the working branch', async () => {
	const version = 'b'.repeat(40);
	const savedLink = { ...link, pushed: commit };
	const save = vi.fn();
	forge.versionFor.mockResolvedValue({ tag: 'v2', pushed: false });
	exec.mockResolvedValue({});
	await expect(
		artifactVersion(
			{
				name: 'Flight Board',
				commit,
				link: savedLink,
				repo: '/library/app/repo.git',
				options: { slug: '', visibility: 'private' },
				save
			},
			undefined,
			'',
			version
		)
	).resolves.toMatchObject({ tag: 'v2' });
	expect(exec).toHaveBeenCalledTimes(1);
	expect(exec.mock.calls[0][1].slice(-4)).toEqual([
		'push',
		'--',
		remote,
		`${version}:refs/tags/v2`
	]);
	expect(save).toHaveBeenCalledWith({
		...savedLink,
		versions: { v2: { commit: version, workingCommit: commit } }
	});
});

const origin = { projectId: 17, path, webUrl: remote.slice(0, -4) };
const main = 'd'.repeat(40);
const appId = '1'.repeat(64);
const installed = { tag: 'v2', commit };
const candidate = { origin, repo: '/library/app/repo.git', id: appId, commit, installed };

/** Emulate Git inspecting the shallow clone, fetching refs and deciding ancestry. */
function mockInstalledHistory({
	verified = true,
	fastForward = false,
	onRelease = true,
	fetched = commit
} = {}) {
	forge.isPublishedVersion.mockResolvedValue(verified);
	let ref = '';
	exec.mockImplementation(async (_program: string, args: string[]) => {
		if (args.includes('--is-shallow-repository')) return { stdout: 'true' };
		if (args.includes('fetch')) {
			ref = args.at(-1) ?? '';
			return {};
		}
		if (args.includes('FETCH_HEAD^{commit}'))
			return { stdout: ref === 'refs/tags/v2' ? fetched : main };
		if (args.includes('--is-ancestor')) {
			const parent = args.at(-2);
			if ((parent === main && fastForward) || (parent === commit && onRelease)) return {};
			throw Object.assign(new Error('not an ancestor'), { code: 1 });
		}
		if (args.includes('push')) return {};
		throw new Error(`Unhandled Git arguments: ${args.join(' ')}`);
	});
}

it('connects a published install on a dedicated branch and does not push main or tags', async () => {
	mockInstalledHistory();
	const linked = await webAppOriginLink(candidate);
	const branch = `devharbour/install-${appId}`;
	expect(linked).toEqual({ ...link, branch, versions: { v2: { commit, published: true } } });
	expect(forge.isPublishedVersion).toHaveBeenCalledWith(project, 'v2', commit);
	expect(
		exec.mock.calls.some(
			([, args]) => args.includes('--unshallow') && args.at(-1) === 'refs/tags/v2'
		)
	).toBe(true);
	const save = vi.fn();
	await backupSource({
		name: 'Flight Board',
		repo: candidate.repo,
		commit,
		link: linked,
		options: { slug: '', visibility: 'private' },
		save
	});
	const pushes = exec.mock.calls.map(([, args]) => args).filter((args) => args.includes('push'));
	expect(pushes).toHaveLength(1);
	expect(pushes[0].slice(-4)).toEqual(['push', '--', remote, `${commit}:refs/heads/${branch}`]);
	expect(save).toHaveBeenCalledWith({ ...linked, pushed: commit });
});

it('keeps main when it can be fast-forwarded', async () => {
	mockInstalledHistory({ fastForward: true });
	await expect(webAppOriginLink(candidate)).resolves.toMatchObject({ branch: 'main' });
});

it('does not connect diverged work if the installed release is not verified', async () => {
	mockInstalledHistory({ verified: false });
	await expect(webAppOriginLink(candidate)).rejects.toThrow('source project changed');
});

it('does not connect unrelated local history', async () => {
	mockInstalledHistory({ onRelease: false });
	await expect(webAppOriginLink(candidate)).rejects.toThrow('source project changed');
});

it('does not connect when the fetched tag changed after verification', async () => {
	mockInstalledHistory({ fetched: 'e'.repeat(40) });
	await expect(webAppOriginLink(candidate)).rejects.toThrow('installed tag changed');
});

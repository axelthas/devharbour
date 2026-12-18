import { beforeEach, expect, it, vi } from 'vitest';
import { artifactVersion, backupSource, type SourceLink } from './sourceBackup.js';

const { exec, forge } = vi.hoisted(() => ({
	exec: vi.fn(),
	forge: {
		status: vi.fn(),
		ensureProject: vi.fn(),
		sourceProject: vi.fn(),
		checkedRemote: vi.fn(),
		gitEnv: vi.fn(),
		versionFor: vi.fn()
	}
}));
vi.mock('node:util', () => ({ promisify: () => exec }));
vi.mock('./marketplace.js', () => ({ marketplace: forge, MarketplaceError: Error }));

const path = 'group/flight-board-source';
const remote = `https://gitlab.example/${path}.git`;
const project = { id: 17, path, httpUrl: remote };
const commit = 'a'.repeat(40);
const link: SourceLink = { projectId: 17, path, host: 'gitlab.example' };

beforeEach(() => {
	vi.resetAllMocks();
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

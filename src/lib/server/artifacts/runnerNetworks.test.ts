import type Docker from 'dockerode';
import { describe, expect, it, vi } from 'vitest';
import { APPS_NETWORK, startPublishedApp } from './runner';

vi.mock('../editor/exec.js', () => ({ execCapture: vi.fn(async () => ({ code: 0 })) }));

const artifact = 'a'.repeat(64);
const stale = 'b'.repeat(64);
const surviving = 'c'.repeat(64);
const internet = 'd'.repeat(64);
const build = { artifact, image: 'runner', output: 'app-build' };
const binding = { networkIds: [], secretNames: [], variables: {} };

/** Model Docker's network membership and keep all daemon operations in memory. */
function fixture(status = 404) {
	const existing = {
		[surviving]: { Id: surviving, Name: 'polaris', Driver: 'bridge', Scope: 'local' },
		[APPS_NETWORK]: { Id: internet, Name: APPS_NETWORK, Driver: 'bridge', Scope: 'local' }
	};
	let networks: Record<string, { NetworkID?: string }> = {};
	let mode: string | undefined;
	const start = vi.fn(async () => {});
	const connect = vi.fn(async (id: string) => {
		if (id === surviving) networks.polaris = { NetworkID: surviving };
		else throw new Error('Unexpected attachment');
	});
	const container = {
		id: 'runner',
		start,
		inspect: async () => ({
			HostConfig: { NetworkMode: mode },
			State: { Running: true },
			NetworkSettings: { Networks: networks }
		})
	};
	const createContainer = vi.fn(async (options: Docker.ContainerCreateOptions) => {
		mode = options.HostConfig?.NetworkMode;
		networks = mode === 'none' ? { none: {} } : { ...options.NetworkingConfig?.EndpointsConfig };
		return container;
	});
	const getNetwork = vi.fn((id: string) => ({
		inspect: async () => {
			const network = existing[id as keyof typeof existing];
			if (!network)
				throw Object.assign(new Error('Docker network inspect failed'), { statusCode: status });
			return network;
		},
		connect: () => connect(id)
	}));
	const docker = {
		getNetwork,
		createContainer,
		getVolume: () => ({
			inspect: async () => ({
				Labels: { 'devharbour.artifact.id': artifact, 'devharbour.artifact.role': 'output' }
			})
		})
	} as unknown as Docker;
	return { docker, createContainer, start, connect, getNetwork };
}

describe('starting published apps with deleted saved networks', () => {
	it('starts with the managed bridge and the other approved network', async () => {
		const f = fixture();
		await startPublishedApp(f.docker, build, 'probe', binding, new Map(), [stale, surviving]);
		expect(f.createContainer).toHaveBeenCalledWith(
			expect.objectContaining({
				HostConfig: expect.objectContaining({ NetworkMode: APPS_NETWORK })
			})
		);
		expect(f.connect.mock.calls).toEqual([[surviving]]);
		expect(f.start).toHaveBeenCalledOnce();
	});

	it('selects a surviving attachment as primary when Internet is off', async () => {
		const f = fixture();
		await startPublishedApp(
			f.docker,
			build,
			'probe',
			binding,
			new Map(),
			[stale, surviving],
			false
		);
		expect(f.createContainer).toHaveBeenCalledWith(
			expect.objectContaining({
				HostConfig: expect.objectContaining({ NetworkMode: 'polaris' })
			})
		);
		expect(f.getNetwork).not.toHaveBeenCalledWith(APPS_NETWORK);
	});

	it('starts without networking when Internet is off and the last attachment is gone', async () => {
		const f = fixture();
		await startPublishedApp(f.docker, build, 'probe', binding, new Map(), [stale], false);
		expect(f.createContainer).toHaveBeenCalledWith(
			expect.objectContaining({
				HostConfig: expect.objectContaining({ NetworkMode: 'none' })
			})
		);
		expect(f.getNetwork).not.toHaveBeenCalledWith(APPS_NETWORK);
		expect(f.start).toHaveBeenCalledOnce();
	});

	it('does not treat daemon permission failures as missing networks', async () => {
		const f = fixture(403);
		await expect(
			startPublishedApp(f.docker, build, 'probe', binding, new Map(), [stale])
		).rejects.toMatchObject({ statusCode: 403 });
		expect(f.createContainer).not.toHaveBeenCalled();
	});

	it('does not skip deleted networks for reviewed service bindings', async () => {
		const f = fixture();
		await expect(
			startPublishedApp(f.docker, build, 'probe', { ...binding, networkIds: [stale] })
		).rejects.toMatchObject({ statusCode: 404 });
		expect(f.createContainer).not.toHaveBeenCalled();
	});
});

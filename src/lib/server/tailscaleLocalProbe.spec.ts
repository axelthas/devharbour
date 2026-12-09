/** Regression for Tailscale discovery while the managed dashboard uses host networking. */
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import type { Writable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import docker from './docker';
import { HOST_TAILSCALE_SOCKET, tailscaleOverview } from './tailscaleStatus';

vi.mock('node:fs/promises', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:fs/promises')>()),
	readFile: vi.fn()
}));
const { inspect } = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock('./docker', () => ({
	default: { getContainer: vi.fn(() => ({ inspect })), run: vi.fn() }
}));

const config = '/home/operator/.config/devharbour/config.json';
const local = { LOCAL_SERVICE_DOCK: '1', DEVHARBOUR_CONFIG: config, HOST_USER: 'operator' };
const image = 'sha256:current-dashboard';

/** Emit the same readiness result as a running, configured Tailscale host. */
async function readyProbe(_image: string, _args: string[], output: Writable) {
	output.write(
		'PROBE ' +
			JSON.stringify({
				status: {
					BackendState: 'Running',
					Self: { DNSName: 'host.tailnet.test.', Capabilities: ['https'] }
				},
				prefs: { OperatorUser: 'operator' }
			})
	);
}

describe('Tailscale readiness helper', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		inspect.mockResolvedValue({ Image: image });
		vi.mocked(readFile).mockResolvedValue(JSON.stringify({ instanceName: 'named-devharbour' }));
		vi.mocked(docker.run).mockImplementation(readyProbe as unknown as typeof docker.run);
	});

	it('uses the configured Docker name in local app mode and keeps the helper isolated', async () => {
		const overview = await tailscaleOverview(local);
		expect(overview).toMatchObject({
			enabled: false,
			ready: true,
			suggestedOrigin: 'https://host.tailnet.test'
		});
		expect(readFile).toHaveBeenCalledWith(config, 'utf8');
		expect(docker.getContainer).toHaveBeenCalledWith('named-devharbour');
		expect(docker.run).toHaveBeenCalledWith(
			image,
			[],
			expect.anything(),
			expect.objectContaining({
				NetworkDisabled: true,
				HostConfig: expect.objectContaining({
					CapDrop: ['ALL'],
					Mounts: [{ Type: 'bind', Source: HOST_TAILSCALE_SOCKET, Target: HOST_TAILSCALE_SOCKET }]
				})
			})
		);
	});

	it('keeps using the container hostname in bridge mode', async () => {
		expect((await tailscaleOverview({ HOST_USER: 'operator' })).ready).toBe(true);
		expect(docker.getContainer).toHaveBeenCalledWith(hostname());
		expect(readFile).not.toHaveBeenCalled();
	});

	it('does not report Tailscale as stopped if the helper cannot run', async () => {
		inspect.mockRejectedValueOnce(new Error('Docker lookup failed'));
		const overview = await tailscaleOverview(local);
		expect(overview.ready).toBe(false);
		expect(overview.checks).toHaveLength(1);
		expect(overview.checks[0].detail).toContain('could not run the Docker check');
		expect(docker.run).not.toHaveBeenCalled();
	});
});

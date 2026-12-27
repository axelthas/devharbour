/** Focused API contract tests with a fake Docker source and target. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './+server';

const { docker, storage } = vi.hoisted(() => ({
	docker: { getContainer: vi.fn(), listContainers: vi.fn(), listNetworks: vi.fn() },
	storage: { readHosts: vi.fn(), writeHosts: vi.fn(), supportsHosts: vi.fn(() => true) }
}));
vi.mock('$lib/server/docker', () => ({ default: docker }));
vi.mock('$lib/server/composeHostsStorage', () => storage);

const target = 'a'.repeat(64);
const source = 'b'.repeat(64);
const network = 'c'.repeat(64);
const endpoints = { sample_net: { NetworkID: network } };
const fixture = { project: 'sample', service: 'api' };
let attached: boolean;
let donorHosts: string;

/** Make a local JSON request without starting a Docker daemon. */
function post(body: Record<string, unknown>) {
	return POST({
		params: { id: target },
		request: new Request('http://localhost/', {
			method: 'POST',
			body: JSON.stringify({ source, network, ...body })
		})
	} as Parameters<typeof POST>[0]);
}

beforeEach(() => {
	vi.clearAllMocks();
	attached = true;
	donorHosts = '192.0.2.2 api\n';
	docker.getContainer.mockImplementation((id: string) => ({
		inspect: async () => ({
			Id: id,
			Name: id === target ? '/dev' : '/sample-api-1',
			State: { Running: true },
			Config: { Hostname: id.slice(0, 12), Labels: { 'devcontainer.local_folder': '/sample' } },
			NetworkSettings: { Networks: id === target && !attached ? {} : endpoints }
		})
	}));
	docker.listContainers.mockResolvedValue([
		{
			Id: source,
			Names: ['/sample-api-1'],
			NetworkSettings: { Networks: endpoints },
			Labels: {
				'com.docker.compose.project': fixture.project,
				'com.docker.compose.service': fixture.service
			}
		}
	]);
	docker.listNetworks.mockResolvedValue([]);
	storage.readHosts.mockImplementation(async (id: string) =>
		id === target ? '192.0.2.2 api # keep\n' : donorHosts
	);
});

describe('Compose hosts import API', () => {
	it('lists sources before attaching without reading either hosts file', async () => {
		attached = false;
		const response = await GET({
			params: { id: target },
			url: new URL('http://localhost/?network=sample_net')
		} as Parameters<typeof GET>[0]);
		expect(await response.json()).toEqual({
			sources: [expect.objectContaining({ id: source, networkId: network })]
		});
		expect(storage.readHosts).not.toHaveBeenCalled();
		await expect(post({ action: 'preview' })).rejects.toMatchObject({ status: 409 });
	});

	it('does not write an identical mapping, even if Apply is requested explicitly', async () => {
		const { revision, noWrite, unchanged } = await (await post({ action: 'preview' })).json();
		expect(noWrite).toBe(true);
		expect(unchanged).toEqual([{ name: 'api', addresses: ['192.0.2.2'] }]);
		expect(await (await post({ action: 'apply', revision })).json()).toEqual({ active: false });
		expect(storage.writeHosts).not.toHaveBeenCalled();
	});

	it('rejects stale or unapproved replacements and writes only an approved fresh revision', async () => {
		donorHosts = '192.0.2.3 api\n';
		const { revision } = await (await post({ action: 'preview' })).json();
		await expect(post({ action: 'apply', revision })).rejects.toMatchObject({ status: 409 });
		donorHosts = '192.0.2.4 api\n';
		await expect(post({ action: 'apply', revision, replace: true })).rejects.toMatchObject({
			status: 409
		});
		expect(storage.writeHosts).not.toHaveBeenCalled();
		const fresh = await (await post({ action: 'preview' })).json();
		expect(
			await (await post({ action: 'apply', revision: fresh.revision, replace: true })).json()
		).toEqual({ active: true });
		expect(storage.writeHosts).toHaveBeenCalledOnce();
		expect(storage.writeHosts).toHaveBeenCalledWith(
			target,
			'192.0.2.2 api # keep\n',
			expect.stringContaining('192.0.2.4\tapi')
		);
	});
});

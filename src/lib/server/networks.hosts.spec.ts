/** Dashboard disconnect orders the hosts restore before detaching the network. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { disconnectContainerNetwork } from './networks';

const { inspect, disconnect, restore } = vi.hoisted(() => ({
	inspect: vi.fn(),
	disconnect: vi.fn(),
	restore: vi.fn()
}));
vi.mock('$lib/server/docker', () => ({
	default: { getContainer: () => ({ inspect }), getNetwork: () => ({ disconnect }) }
}));
vi.mock('./composeHostsStorage', () => ({ restoreHostsBeforeDisconnect: restore }));

const target = 'a'.repeat(64);
const fixture = {
	Id: target,
	Name: '/fixture',
	State: { Running: true },
	Config: { Labels: { 'devcontainer.local_folder': '/fixture' } },
	HostConfig: { NetworkMode: 'bridge' },
	NetworkSettings: { Networks: { bridge: {}, sample_net: {} } }
};

beforeEach(() => {
	vi.resetAllMocks();
	inspect.mockResolvedValue(fixture);
	disconnect.mockResolvedValue(undefined);
});

describe('disconnect with Compose hosts', () => {
	it('restores the matching import before disconnecting', async () => {
		restore.mockResolvedValueOnce(true);
		const result = await disconnectContainerNetwork(target, 'sample_net');
		expect(restore).toHaveBeenCalledWith(fixture, 'sample_net');
		expect(restore.mock.invocationCallOrder[0]).toBeLessThan(
			disconnect.mock.invocationCallOrder[0]
		);
		expect(result.steps).toContain('restore original hosts for sample_net');
	});

	it('does not detach when hosts restoration fails', async () => {
		restore.mockRejectedValueOnce(new Error('Hosts changed outside DevHarbour'));
		await expect(disconnectContainerNetwork(target, 'sample_net')).rejects.toThrow(
			'Hosts changed outside DevHarbour'
		);
		expect(disconnect).not.toHaveBeenCalled();
	});
});

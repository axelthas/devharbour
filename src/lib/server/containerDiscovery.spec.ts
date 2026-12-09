/** Verify that the dashboard and polling discover the same devcontainers and services. */
import { expect, it, vi } from 'vitest';
import { GET } from '../../routes/api/containers/+server';
import { loadDashboardData } from './dashboardData';

const { listContainers, inspect } = vi.hoisted(() => ({
	listContainers: vi.fn(),
	inspect: vi.fn()
}));

vi.mock('./docker', () => ({
	default: { listContainers, getContainer: () => ({ inspect }) }
}));
vi.mock('./workspaces', () => ({
	WORKSPACE_ROOT: '/workspaces',
	loadMergedWorkspaces: async () => [],
	resolveContainerWorkspaceFolder: () => undefined
}));

/** Create a portless running Docker container unless the fixture overrides a field. */
function container(id: number, image: string, overrides: Record<string, unknown> = {}) {
	return {
		Id: id.toString(16).padStart(12, '0'),
		Names: [`/container-${id}`],
		Image: image,
		State: 'running',
		Labels: {},
		Ports: [],
		...overrides
	};
}

it('uses config labels or generated image basenames without requiring published ports', async () => {
	const labels = { 'devcontainer.config_file': '/workspaces/repo/.devcontainer/devcontainer.json' };
	const compose = { 'com.docker.compose.project': 'repo' };
	const stopped = container(2, 'ubuntu:24.04', { Labels: labels, State: 'exited' });
	listContainers.mockResolvedValue([
		container(1, 'ubuntu:24.04', { Labels: labels }),
		stopped,
		container(3, 'localhost:5000/team/vsc-project-features-uid:latest@sha256:0123456789abcdef'),
		container(4, 'jb-project-uid:latest'),
		container(5, 'vsc-project-features', { Labels: { ...labels, ...compose } }),
		container(6, 'postgres:17', { Labels: compose }),
		container(7, 'nginx:latest', { Ports: [{ PrivatePort: 80, PublicPort: 8080, Type: 'tcp' }] }),
		container(8, 'nginx:latest', { Ports: [{ PrivatePort: 80, Type: 'tcp' }] }),
		container(9, 'my-vsc-project-uid'),
		container(10, 'vsc-project-uid-extra'),
		container(11, 'other:vsc-project-uid', { Names: ['/jb-project-uid'] }),
		container(12, 'team/vsc-project-uid/other'),
		container(13, 'devcontainer-tools-features')
	]);
	inspect.mockResolvedValue({ Id: stopped.Id, HostConfig: { PortBindings: {} } });

	const initial = (await loadDashboardData()).containers;
	const polled = await (await GET({} as Parameters<typeof GET>[0])).json();
	expect(polled).toEqual(JSON.parse(JSON.stringify(initial)));
	expect(initial.map(({ name, isDevcontainer, state }) => [name, isDevcontainer, state])).toEqual([
		['/container-1', true, 'running'],
		['/container-2', true, 'exited'],
		['/container-3', true, 'running'],
		['/container-4', true, 'running'],
		['/container-5', true, 'running'],
		['/container-6', false, 'running'],
		['/container-7', false, 'running']
	]);
	expect(initial[0].ports).toEqual({});
	expect(initial[1].ports).toEqual({});
	expect(initial[6].ports).toEqual({ '80': '8080' });
});

it('preserves live and stopped port binding metadata on initial load and polling', async () => {
	const live = container(1, 'nginx:latest', {
		Ports: [
			{ PrivatePort: 80, PublicPort: 8080, IP: '0.0.0.0', Type: 'tcp' },
			{ PrivatePort: 80, PublicPort: 8080, IP: '::', Type: 'tcp' }
		]
	});
	const stopped = container(2, 'nginx:latest', { State: 'exited' });
	listContainers.mockResolvedValue([live, stopped]);
	inspect.mockResolvedValue({
		Id: stopped.Id,
		HostConfig: { PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8081' }] } }
	});

	const initial = (await loadDashboardData()).containers;
	const polled = await (await GET({} as Parameters<typeof GET>[0])).json();
	const expected = [
		{
			name: '/container-1',
			portBindings: [
				{ containerPort: '80', hostPort: '8080', hostIp: '0.0.0.0', protocol: 'tcp' },
				{ containerPort: '80', hostPort: '8080', hostIp: '::', protocol: 'tcp' }
			]
		},
		{
			name: '/container-2',
			portBindings: [
				{ containerPort: '80', hostPort: '8081', hostIp: '127.0.0.1', protocol: 'tcp' }
			]
		}
	];
	expect(initial).toMatchObject(expected);
	expect(polled).toMatchObject(expected);
});

it('lists portless host-network services without adding port bindings', async () => {
	const host = { NetworkMode: 'host' };
	const stopped = container(2, 'nginx:latest', { HostConfig: host, State: 'exited' });
	listContainers.mockResolvedValue([
		container(1, 'devharbour-local:example', { Names: ['/devharbour'], HostConfig: host }),
		stopped,
		container(3, 'nginx:latest', { HostConfig: { NetworkMode: 'bridge' } }),
		container(4, 'vsc-project-uid', { HostConfig: host })
	]);
	inspect.mockResolvedValue({ Id: stopped.Id, HostConfig: { PortBindings: {} } });

	const initial = (await loadDashboardData()).containers;
	const polled = await (await GET({} as Parameters<typeof GET>[0])).json();
	expect(polled).toEqual(JSON.parse(JSON.stringify(initial)));
	expect(
		initial.map(({ name, isDevcontainer, state, ports, portBindings }) => ({
			name,
			isDevcontainer,
			state,
			ports,
			portBindings
		}))
	).toEqual([
		{ name: '/devharbour', isDevcontainer: false, state: 'running', ports: {}, portBindings: [] },
		{ name: '/container-2', isDevcontainer: false, state: 'exited', ports: {}, portBindings: [] },
		{ name: '/container-4', isDevcontainer: true, state: 'running', ports: {}, portBindings: [] }
	]);
});

it('marks a Docker container in the dock and gives its published ports the HTTP app rule', async () => {
	const { mkdtemp, rm } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const { dockPromotionKey, saveDockPromotion } = await import('./dockPromotions');
	const directory = await mkdtemp(join(tmpdir(), 'discovery-dock-'));
	process.env.DOCK_PROMOTIONS_FILE = join(directory, 'dock-promotions.json');
	try {
		await saveDockPromotion(dockPromotionKey({}, '/grafana'), true);
		const published = (port: number) => ({
			Ports: [{ PrivatePort: port, PublicPort: port + 40000, Type: 'tcp', IP: '127.0.0.1' }]
		});
		listContainers.mockResolvedValue([
			container(5, 'grafana/grafana', { Names: ['/grafana'], ...published(3333) }),
			container(6, 'registry:2', { Names: ['/registry'], ...published(5000) })
		]);
		inspect.mockResolvedValue({ HostConfig: { PortBindings: {} } });
		const [grafana, registry] = (await loadDashboardData()).containers;
		expect(grafana).toMatchObject({ isPromoted: true, serviceAppProtocols: { '3333': 'http' } });
		expect(registry.isPromoted).toBeUndefined();
		expect(registry.serviceAppProtocols).toBeUndefined();
	} finally {
		delete process.env.DOCK_PROMOTIONS_FILE;
		await rm(directory, { recursive: true, force: true });
	}
});

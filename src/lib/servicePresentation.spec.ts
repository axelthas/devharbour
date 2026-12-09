import { expect, it } from 'vitest';
import { directServiceUrl, serviceActions } from './servicePresentation';
import type { ContainerData } from './types';
import type { ServiceIdentity } from './serviceIdentity';

const identity: ServiceIdentity = {
	name: 'SWIM Explorer',
	protocol: 'https',
	app: 'map',
	path: '/maps',
	launch: 'viewer',
	source: 'yours',
	allowInViewer: true
};
const container: ContainerData = {
	id: '123456789abc',
	name: 'swim',
	projectName: 'swim',
	image: 'example',
	state: 'running',
	isDevcontainer: false,
	ports: { '5000': '13000' },
	portBindings: [{ containerPort: '5000', hostPort: '13000', hostIp: '127.0.0.1', protocol: 'tcp' }]
};

it('prefers the viewer and offers a direct link for a container in the dock', () => {
	const docked = { ...container, isPromoted: true };
	const routes = serviceActions(docked, '5000', {}, 'https', 'dashboard.example', identity);
	expect(routes.viewer).toContain('/service?cid=123456789abc&port=5000');
	expect(routes.primary).toBe(routes.viewer);
	expect(routes.direct).toBe(`${routes.viewer}&destination=direct`);
	expect(
		serviceActions(docked, '5000', {}, 'https', 'dashboard.example', {
			...identity,
			launch: 'direct'
		}).primary
	).toBe(routes.direct);
});

it('gives no viewer route from the retired viewer setting alone', () => {
	expect(
		serviceActions(container, '5000', {}, 'https', 'dashboard.example', identity).viewer
	).toBeUndefined();
});

it('does not grant a viewer route from a project declaration or override a global block', () => {
	expect(
		serviceActions(container, '5000', {}, 'https', 'dashboard.example', {
			...identity,
			source: 'project',
			allowInViewer: false
		}).primary
	).toBeUndefined();
	expect(
		serviceActions(container, '5000', { '5000': 'off' }, 'https', 'dashboard.example', identity)
			.viewer
	).toBeUndefined();
	expect(
		serviceActions(container, '5000', {}, 'gateway', 'dashboard.example', identity).viewer
	).toBeUndefined();
});

it('uses the live published TCP port for direct URLs and does not substitute a UDP binding', () => {
	expect(directServiceUrl(container, '5000', '127.0.0.1', 'https', '/maps')).toBe(
		'https://127.0.0.1:13000/maps'
	);
	expect(
		directServiceUrl(
			{
				...container,
				portBindings: [
					{ containerPort: '5000', hostPort: '13001', hostIp: '0.0.0.0', protocol: 'tcp' }
				]
			},
			'5000',
			'dashboard.example',
			'http'
		)
	).toBe('http://dashboard.example:13001/');
	expect(
		directServiceUrl(
			{
				...container,
				portBindings: [
					{ containerPort: '5000', hostPort: '13000', hostIp: '0.0.0.0', protocol: 'udp' }
				]
			},
			'5000',
			'dashboard.example',
			'http'
		)
	).toBeUndefined();
});

import { describe, expect, it } from 'vitest';
import { serviceProtocol } from './serviceProtocol';
import { serviceOverrideKey } from './serviceIdentities';
import type { ServiceOverride } from '../serviceIdentity';

const labels = {
	'devcontainer.config_file': '/repo/.devcontainer/devcontainer.json',
	'devcontainer.local_folder': '/repo'
};
const dev = { Name: '/dev', Config: { Labels: labels, Image: 'image' } };
const plain = { Name: '/service', Config: { Labels: {}, Image: 'image' } };
const setting: ServiceOverride = {
	name: 'App',
	protocol: 'https',
	app: 'web',
	path: '/',
	launch: 'viewer',
	allowInViewer: false
};

describe('devcontainer app protocol', () => {
	it('defaults every published TCP devcontainer port to HTTP, including port 443', () => {
		expect(serviceProtocol(dev, '443', 'https', undefined, {})).toBe('http');
		expect(serviceProtocol(dev, '5012', undefined, undefined, {})).toBe('http');
	});
	it('honors local settings and explicit off without broadening non-devcontainers', () => {
		const overrides = { [serviceOverrideKey(labels, '/dev', '5012')]: setting };
		expect(serviceProtocol(dev, '5012', undefined, undefined, overrides)).toBe('https');
		expect(serviceProtocol(dev, '5012', undefined, 'off', overrides)).toBe('off');
		expect(serviceProtocol(plain, '5012', undefined, undefined, {})).toBeUndefined();
	});
	it('honors HTTPS when configured for an unknown port', () => {
		expect(serviceProtocol(dev, '5012', undefined, 'https', {})).toBe('https');
	});
});

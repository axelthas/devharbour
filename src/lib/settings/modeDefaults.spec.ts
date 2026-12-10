import { describe, expect, it } from 'vitest';
import { modeDefaults, withModeDefault } from './modeDefaults';

describe('modeDefaults', () => {
	it('turns local app viewing on for plain local access', () => {
		const both = ['local-service-dock', 'local-allow-wildcard-bindings'];
		expect(modeDefaults({})).toEqual(both);
		expect(modeDefaults({ 'bind-address': '127.0.0.1' })).toEqual(both);
		expect(modeDefaults({ 'local-service-dock': false })).toEqual(['local-service-dock']);
	});

	it('turns services on all interfaces on for Tailscale access', () => {
		expect(modeDefaults({ 'tailscale-socket': '/var/run/tailscale/tailscaled.sock' })).toEqual([
			'tailscale-allow-wildcard-bindings'
		]);
	});

	it('turns nothing on behind a proxy, the path gateway or another address', () => {
		expect(modeDefaults({ origin: 'https://dev.example' })).toEqual([]);
		expect(modeDefaults({ gateway: true })).toEqual([]);
		expect(modeDefaults({ 'bind-address': '0.0.0.0' })).toEqual([]);
	});

	it('changes only the default of a definition', () => {
		const definition = { type: 'boolean', title: 'T', description: 'D', default: false } as never;
		expect(withModeDefault('local-service-dock', definition, {})).toMatchObject({
			title: 'T',
			default: true
		});
		expect(withModeDefault('gateway', definition, {})).toBe(definition);
	});
});

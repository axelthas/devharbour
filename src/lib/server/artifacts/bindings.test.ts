import { describe, expect, it } from 'vitest';
import { planBindings, type ServiceEndpoint } from './bindings';
import { parseAppManifest } from './manifest';

const containerId = 'a'.repeat(64);
const networkId = 'b'.repeat(64);
const binding = { need: 'fdp', containerId, networkId, port: 4222 };
const endpoint: ServiceEndpoint = {
	containerId,
	networkId,
	port: 4222,
	address: '172.19.0.8',
	protocol: 'nats'
};
const manifest = parseAppManifest(
	JSON.stringify({
		kind: 'webapp',
		templateVersion: 1,
		needs: [
			{ key: 'fdp', protocol: 'nats', access: 'read', secret: 'fdp_reader' },
			{ key: 'logs', protocol: 'http', access: 'read', optional: true, secret: 'logs' }
		]
	})
);

describe('service binding plans', () => {
	it('emits only the approved network, server URL, and bound secret reference', () => {
		expect(planBindings(manifest, [binding], [endpoint])).toEqual({
			networkIds: [networkId],
			variables: { DEVHARBOUR_NEED_FDP_URL: 'nats://172.19.0.8:4222' },
			secretNames: ['fdp_reader']
		});
	});

	it('handles an IPv6 endpoint', () => {
		expect(
			planBindings(manifest, [binding], [{ ...endpoint, address: 'fd00::1234' }]).variables
		).toEqual({
			DEVHARBOUR_NEED_FDP_URL: 'nats://[fd00::1234]:4222'
		});
	});

	it.each([
		{ networkId: 'd'.repeat(64) },
		{ containerId: 'd'.repeat(64) },
		{ port: 80 },
		{ protocol: 'http' as const },
		{ address: 'service.example.com' }
	])('rejects a changed or untrusted endpoint: %o', (changed) => {
		expect(() => planBindings(manifest, [binding], [{ ...endpoint, ...changed }])).toThrow(
			'Recheck the service binding for fdp.'
		);
	});

	it('rejects missing and duplicate approvals', () => {
		expect(() => planBindings(manifest, [], [endpoint])).toThrow('Bind the required needs: fdp.');
		expect(() => planBindings(manifest, [binding, binding], [endpoint])).toThrow('duplicate');
	});
});

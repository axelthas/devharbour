import { describe, expect, it } from 'vitest';
import {
	composeHostsSource,
	planComposeHosts,
	restoreComposeHosts,
	reviewComposeHosts
} from './composeHostsPlan';

const target =
	'127.0.0.1 localhost\n10.10.0.20 dev\n10.10.0.2 api local-alias # keep\n# local note\n';

function plan(donor: string, current = target, filter = true) {
	return planComposeHosts({
		target: current,
		donor,
		identityNames: ['dev', 'donor'],
		foreignAddress: (ip) => filter && ip.startsWith('10.10.')
	});
}

describe('Compose hosts import', () => {
	it('imports both service addresses in source order, without taking donor identity', () => {
		const result = plan('127.0.0.1 localhost\n10.20.0.3 donor API\n10.20.0.2 api\n');
		expect(result.mappings).toEqual(['10.20.0.3\tAPI', '10.20.0.2\tapi']);
		expect(result.conflicts).toEqual(['10.10.0.2 api']);
		expect(result.text).toContain('10.10.0.2\tlocal-alias # keep');
		expect(result.text).toContain('10.10.0.20 dev');
		expect(restoreComposeHosts(result.text)).toEqual({ active: true, text: target });
	});

	it('does not import addresses on the wrong instance network', () => {
		const result = plan('10.10.0.2 api\n10.20.0.2 api\n224.1.1.1 multicast-feed\n');
		expect(result.skipped).toEqual(['10.10.0.2 api (another Docker network)']);
		expect(result.mappings).toEqual(['10.20.0.2\tapi', '224.1.1.1\tmulticast-feed']);
	});

	it('keeps identical aliases and the original file byte-for-byte', () => {
		const result = plan('10.10.0.2 API local-alias\n', target, false);
		expect(result.text).toBe(target);
		expect(result.conflicts).toEqual([]);
		expect(result.unchanged.map(({ name }) => name)).toEqual(['API', 'local-alias']);
	});

	it('does not replace an existing alias when only a new alias shares its address', () => {
		const result = plan('10.10.0.2 api extra\n', target, false);
		expect(result.mappings).toEqual(['10.10.0.2\textra']);
		expect(result.conflicts).toEqual([]);
		expect(result.text).toContain('10.10.0.2 api local-alias # keep');
		expect(restoreComposeHosts(result.text).text).toBe(target);
	});

	it('reports the ordered address lists when an existing alias changes', () => {
		const result = plan('10.20.0.2 api\n10.20.0.3 api\n');
		expect(result.changes).toEqual([
			{ name: 'api', before: ['10.10.0.2'], after: ['10.20.0.2', '10.20.0.3'] }
		]);
	});

	it('refreshes from a second source without stacking imports or losing the original', () => {
		const first = plan('10.20.0.2 api\n');
		const second = plan('10.30.0.3 api\n', first.text + '# added after import\n');
		expect(second.text).not.toContain('10.20.0.2');
		expect(restoreComposeHosts(second.text).text).toBe(target + '# added after import\n');
	});

	it('reports actual changes against an installed overlay', () => {
		const current = plan('10.20.0.2 api extra\n').text;
		expect(reviewComposeHosts(current, current, ['api', 'extra']).noWrite).toBe(true);
		const next = plan('10.20.0.3 api\n', current).text;
		expect(reviewComposeHosts(current, next, ['api']).changes).toEqual([
			{ name: 'api', before: ['10.20.0.2'], after: ['10.20.0.3'] },
			{ name: 'extra', before: ['10.20.0.2'], after: [] }
		]);
	});

	it('stores the source and network inside the reversible overlay', () => {
		const source = { sourceId: 'a'.repeat(64), networkId: 'b'.repeat(64) };
		const { text } = planComposeHosts({
			target,
			donor: '10.20.0.2 api\n',
			identityNames: [],
			foreignAddress: () => false,
			source
		});
		expect(composeHostsSource(text)).toEqual(source);
		expect(restoreComposeHosts(text).text).toBe(target);
	});

	it('does not overwrite external changes to a partially replaced line during undo', () => {
		const result = plan('10.20.0.2 api\n');
		expect(() => restoreComposeHosts(result.text.replace('\tlocal-alias', '\tchanged'))).toThrow(
			/changed outside DevHarbour/
		);
	});
});

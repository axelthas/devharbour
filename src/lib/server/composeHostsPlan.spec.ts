import { describe, expect, it } from 'vitest';
import { planComposeHosts, restoreComposeHosts } from './composeHostsPlan';

const target =
	'127.0.0.1 localhost\n10.10.0.20 dev\n10.10.0.2 api local-alias # keep\n# local note\n';

function plan(donor: string, current = target) {
	return planComposeHosts({
		target: current,
		donor,
		identityNames: ['dev', 'donor'],
		foreignAddress: (ip) => ip.startsWith('10.10.')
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

	it('refreshes from a second source without stacking imports or losing the original', () => {
		const first = plan('10.20.0.2 api\n');
		const second = plan('10.30.0.3 api\n', first.text + '# added after import\n');
		expect(second.text).not.toContain('10.20.0.2');
		expect(restoreComposeHosts(second.text).text).toBe(target + '# added after import\n');
	});

	it('does not overwrite external changes to a partially replaced line during undo', () => {
		const result = plan('10.20.0.2 api\n');
		expect(() => restoreComposeHosts(result.text.replace('\tlocal-alias', '\tchanged'))).toThrow(
			/changed outside DevHarbour/
		);
	});
});

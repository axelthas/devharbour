import { describe, expect, it } from 'vitest';
import {
	parseDeviceCode,
	parseTunnelStatus,
	tunnelFailure,
	tunnelName,
	tunnelUrl
} from './vscodeDevTypes';

const BANNER = '*\r\n* Visual Studio Code Server\r\n*\n';
const CODE_LINE =
	'To grant access to the server, please log into https://github.com/login/device and use code 8860-781F\n';

describe('vscode.dev tunnel', () => {
	it('builds a tunnel name of at most 20 valid characters', () => {
		const id = 'ab12cd34ef56'.padEnd(64, '0');
		expect(tunnelName('stupefied_moore', id)).toBe('dh-stupefied-mo-ab12');
		expect(tunnelName('Polaris.ICE--atm1', id)).toBe('dh-polaris-ice-ab12');
		expect(tunnelName('web', id)).toBe('dh-web-ab12');
		expect(tunnelName('___', id)).toBe('dh-ab12cd34ef56');
		for (const name of ['stupefied_moore', 'a-very-long-container-name-1', '___', 'x'])
			expect(tunnelName(name, id)).toMatch(/^[a-z0-9-]{1,20}$/);
	});

	it('builds the vscode.dev address of a folder', () => {
		expect(tunnelUrl('dh-web-ab12', '/workspaces/my project')).toBe(
			'https://vscode.dev/tunnel/dh-web-ab12/workspaces/my%20project'
		);
		expect(tunnelUrl('dh-web-ab12', '/')).toBe('https://vscode.dev/tunnel/dh-web-ab12/');
	});

	it('finds the device code that the CLI waits for', () => {
		expect(parseDeviceCode(BANNER)).toBeUndefined();
		expect(parseDeviceCode(BANNER + CODE_LINE)).toEqual({
			url: 'https://github.com/login/device',
			code: '8860-781F'
		});
		const prefixed = `[2026-12-06 23:19:01] info ${CODE_LINE.replace('8860-781F', 'ABCD-1234')}`;
		expect(parseDeviceCode(BANNER + CODE_LINE + prefixed)?.code).toBe('ABCD-1234');
	});

	it('ignores a device code of another address and a used device code', () => {
		expect(
			parseDeviceCode('please log into https://example.com/login/device and use code 8860-781F')
		).toBeUndefined();
		expect(
			parseDeviceCode(
				`${CODE_LINE}[2026-12-06 23:20:00] info Creating tunnel with the name: dh-web-ab12\n`
			)
		).toBeUndefined();
	});

	it('reads the status of the CLI', () => {
		expect(parseTunnelStatus('{"tunnel":null,"service_installed":false}\n')).toEqual({
			running: false,
			connected: false
		});
		expect(
			parseTunnelStatus(
				'{"tunnel":{"name":null,"started_at":"2026-12-06T23:18:59Z","tunnel":"Disconnected"},"service_installed":false}'
			)
		).toEqual({ running: true, connected: false });
		expect(
			parseTunnelStatus(
				'warning\n{"tunnel":{"name":"dh-web-ab12","tunnel":"Connected"},"service_installed":false}\n'
			)
		).toEqual({ running: true, connected: true, name: 'dh-web-ab12' });
		expect(parseTunnelStatus('')).toBeUndefined();
		expect(parseTunnelStatus('{not json')).toBeUndefined();
		expect(
			parseTunnelStatus('{"tunnel":{"name":"a b/../c","tunnel":"Connected"}}')?.name
		).toBeUndefined();
	});

	it('returns the last error line of the CLI as plain text', () => {
		expect(tunnelFailure(BANNER + CODE_LINE)).toBeUndefined();
		expect(
			tunnelFailure(
				'[2026-12-06 23:19:30] error first\n[2026-12-06 23:19:31] info x\n[2026-12-06 23:19:32] error no tunnel process is \u001b[0mcurrently running\r\n'
			)
		).toBe('no tunnel process is  [0mcurrently running');
		expect(tunnelFailure('[2026-12-06 23:19:30] error bad token abc')).toBeUndefined();
	});
});

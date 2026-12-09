/** Port detail lines and their local links. */
import { describe, expect, it } from 'vitest';
import { localUrl, portDetails } from './publishedPorts';

const binding = (containerPort: string, hostPort: string, hostIp: string, protocol = 'tcp') => ({
	containerPort,
	hostPort,
	hostIp,
	protocol
});

describe('port details', () => {
	it('folds IPv4 and IPv6 bindings of one port into one line', () => {
		const rows = portDetails({ '8000': '18000' }, [
			binding('8000', '18000', '0.0.0.0'),
			binding('8000', '18000', '::')
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ exposure: 'all', addresses: ['0.0.0.0', '::'] });
		expect(localUrl(rows[0], 'http')).toBe('http://127.0.0.1:18000/');
	});

	it('keeps ports without bindings and lists UDP separately', () => {
		const rows = portDetails({ '5000': '5000' }, [binding('5353', '5353', '127.0.0.1', 'udp')]);
		expect(rows.map((row) => `${row.containerPort}/${row.protocol}`)).toEqual([
			'5000/tcp',
			'5353/udp'
		]);
		expect(rows[0].exposure).toBeNull();
	});

	it('uses the bound address, IPv6 loopback and the saved start path', () => {
		const [specific] = portDetails({}, [binding('80', '8080', '192.168.1.5')]);
		expect(localUrl(specific, 'https', 'vnc.html')).toBe('https://192.168.1.5:8080/vnc.html');
		const [ipv6] = portDetails({}, [binding('80', '8081', '::1')]);
		expect(localUrl(ipv6, 'http', '/app/')).toBe('http://[::1]:8081/app/');
	});
});

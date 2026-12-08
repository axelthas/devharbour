import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./docker', () => ({ default: {} }));

import {
	dashboardRoute,
	describeRoutes,
	hasDashboardRoute,
	startDashboardServe
} from './tailscaleDashboard';
import { evaluateTailscale, parseProbeOutput } from './tailscaleStatus';
import type { ServeConfig } from './tailscaleServe';

const HOST = 'node.example.ts.net';
const route = { hostname: HOST, port: 443, upstream: 3000 };
const web = (port: number, target: string) => ({
	TCP: { [port]: { HTTPS: true } },
	Web: { [`${HOST}:${port}`]: { Handlers: { '/': { Proxy: target } } } }
});

/** A Serve client over one in-memory configuration. */
function fakeClient(initial: ServeConfig = {}) {
	const store = { config: initial, writes: 0, fail: false };
	return {
		store,
		async update(merge: (config: ServeConfig) => ServeConfig | null | Promise<ServeConfig | null>) {
			if (store.fail) throw new Error('HTTP 403');
			const next = await merge(structuredClone(store.config));
			if (next) {
				store.config = next;
				store.writes++;
			}
			return store.config;
		}
	};
}

let dir: string;
let journal: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'devharbour-ts-'));
	journal = join(dir, 'dashboard-serve.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('DevHarbour route on Tailscale', () => {
	it('reads the route from ORIGIN and PORT', () => {
		expect(dashboardRoute({ ORIGIN: `https://${HOST}`, PORT: '3005' })).toEqual({
			...route,
			upstream: 3005
		});
		expect(dashboardRoute({ ORIGIN: `https://${HOST}:8443` })?.port).toBe(8443);
		for (const ORIGIN of [undefined, `http://${HOST}`, 'https://example.com', 'nonsense'])
			expect(dashboardRoute({ ORIGIN })).toBeNull();
	});

	it('serves itself at start, keeps other routes, and removes only its route at stop', async () => {
		const other = web(8443, 'http://127.0.0.1:9000');
		const client = fakeClient(structuredClone(other));
		const serve = await startDashboardServe(client, route, journal);
		expect(serve.state?.state).toBe('serving');
		expect(hasDashboardRoute(client.store.config, route)).toBe(true);
		expect(JSON.parse(readFileSync(journal, 'utf8'))).toEqual(route);
		await serve.close();
		expect(client.store.config).toEqual(other);
		expect(existsSync(journal)).toBe(false);
	});

	it('does not change a route that the operator made, and never removes it', async () => {
		const manual = web(443, 'http://localhost:3000');
		const client = fakeClient(structuredClone(manual));
		const serve = await startDashboardServe(client, route, journal);
		expect(serve.state?.state).toBe('existing');
		await serve.close();
		expect(client.store.config).toEqual(manual);
		expect(client.store.writes).toBe(0);
	});

	it('reports a conflict and a failure without throwing', async () => {
		const taken = web(443, 'http://127.0.0.1:8080');
		const client = fakeClient(structuredClone(taken));
		expect((await startDashboardServe(client, route, journal)).state?.state).toBe('conflict');
		expect(client.store.config).toEqual(taken);
		const denied = fakeClient();
		denied.store.fail = true;
		expect((await startDashboardServe(denied, route, journal)).state?.state).toBe('failed');
	});

	it('removes the route of a crashed run, but not after the operator edited it', async () => {
		writeFileSync(journal, JSON.stringify(route));
		const stale = fakeClient(web(443, 'http://127.0.0.1:3000'));
		await startDashboardServe(stale, null, journal);
		expect(stale.store.config).toEqual({ TCP: {}, Web: {} });
		writeFileSync(journal, JSON.stringify(route));
		const edited = { ...web(443, 'http://127.0.0.1:3000'), AllowFunnel: { [`${HOST}:443`]: true } };
		const kept = fakeClient(structuredClone(edited));
		await startDashboardServe(kept, null, journal);
		expect(kept.store.config).toEqual(edited);
	});
});

describe('routes table', () => {
	it('lists every route with reach and owner', () => {
		const config: ServeConfig = {
			TCP: {
				'443': { HTTPS: true },
				'10000': { HTTPS: true },
				'8401': { HTTPS: true },
				'2222': { TCPForward: '127.0.0.1:22' }
			},
			Web: {
				...web(443, 'http://127.0.0.1:3000').Web,
				...web(10000, 'http://127.0.0.1:3100').Web,
				...web(8401, 'http://127.0.0.1:3003').Web
			},
			AllowFunnel: { [`${HOST}:10000`]: true },
			Foreground: {
				session: { Web: { [`${HOST}:9443`]: { Handlers: { '/docs': { Path: '/srv/docs' } } } } }
			}
		};
		const rows = describeRoutes(config, {
			dashboard: route,
			mcpPort: 10000,
			serviceRange: [8400, 8499]
		});
		expect(rows.map((r) => [r.port, r.reach, r.owner, r.purpose])).toEqual([
			[443, 'tailnet', 'devharbour', 'DevHarbour'],
			[2222, 'tailnet', 'you', ''],
			[8401, 'tailnet', 'devharbour', 'Service in a container'],
			[9443, 'tailnet', 'you', ''],
			[10000, 'internet', 'devharbour', 'MCP server']
		]);
		expect(rows[1].target).toBe('tcp: 127.0.0.1:22');
		expect(rows[3].target).toBe('files: /srv/docs');
		expect(describeRoutes({})).toEqual([]);
	});
});

describe('host checks', () => {
	const status = {
		BackendState: 'Running',
		Self: { DNSName: `${HOST}.`, CapMap: { https: null } }
	};

	it('passes when the host is ready', () => {
		const result = evaluateTailscale(
			{ reachable: true, status, prefs: { OperatorUser: 'axel' } },
			'axel'
		);
		expect(result.ready).toBe(true);
		expect(result.dnsName).toBe(HOST);
		expect(result.checks.every((c) => !c.command && !c.link)).toBe(true);
	});

	it('gives the one operator command when the account is not the operator', () => {
		const result = evaluateTailscale(
			{ reachable: true, status, prefs: { OperatorUser: '' } },
			'axel'
		);
		expect(result.ready).toBe(false);
		expect(result.checks.find((c) => c.id === 'operator')?.command).toBe(
			'sudo tailscale set --operator=axel'
		);
		expect(evaluateTailscale({ reachable: true, status }, 'a;rm -rf').checks[2].command).toBe(
			'sudo tailscale set --operator=$USER'
		);
	});

	it('fails in order: not running, not signed in, no HTTPS', () => {
		const down = evaluateTailscale({ reachable: false }, 'axel');
		expect(down.checks.map((c) => c.ok)).toEqual([false, false, false, false]);
		expect(down.checks[0].link).toContain('tailscale.com/download');
		expect(down.checks[2].command).toBeUndefined();
		const out = evaluateTailscale(
			{ reachable: true, status: { BackendState: 'NeedsLogin' } },
			'axel'
		);
		expect(out.checks[1].command).toBe('sudo tailscale up');
		const plain = evaluateTailscale(
			{
				reachable: true,
				status: { BackendState: 'Running', Self: { DNSName: `${HOST}.` } },
				prefs: { OperatorUser: 'axel' }
			},
			'axel'
		);
		expect(plain.checks.map((c) => c.ok)).toEqual([true, true, true, false]);
	});

	it('reads the helper output and treats anything else as not running', () => {
		const line = 'PROBE ' + JSON.stringify({ status, prefs: { OperatorUser: 'axel' } });
		expect(parseProbeOutput(`noise\r\n${line}\n`)).toMatchObject({ reachable: true, status });
		expect(parseProbeOutput('PROBE {}')).toEqual({ reachable: false });
		expect(parseProbeOutput('PROBE not-json')).toEqual({ reachable: false });
		expect(parseProbeOutput('')).toEqual({ reachable: false });
	});
});

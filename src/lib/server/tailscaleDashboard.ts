/**
 * Tailscale for DevHarbour itself: serve the DevHarbour port on its HTTPS port at
 * start, remove that route at stop, list every Serve and Funnel route of the host,
 * and evaluate whether the host is ready for Tailscale access.
 *
 * DevHarbour changes only the route that it created and recorded. A route that the
 * operator made stays as it is, also when it uses the same port.
 * `src/server.ts` imports this module, so it uses relative `.js` imports only.
 */
import { request } from 'node:http';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { allocateServePort, type ServeConfig } from './tailscaleServe.js';

type Client = {
	update: (
		merge: (config: ServeConfig) => ServeConfig | null | Promise<ServeConfig | null>
	) => Promise<ServeConfig>;
};

export interface DashboardRoute {
	hostname: string;
	port: number;
	upstream: number;
}

/** What happened to the DevHarbour route at start. The Settings page shows it. */
export interface DashboardServeState {
	state: 'serving' | 'existing' | 'conflict' | 'failed';
	url: string;
	message: string;
}

export const DASHBOARD_SERVE_JOURNAL = '/data/dashboard-serve.json';
const STATE_KEY = '__devharbourDashboardServe';

/** Share the result between the server entry point and the SvelteKit bundle. */
export function dashboardServeState(): DashboardServeState | undefined {
	return (globalThis as Record<string, unknown>)[STATE_KEY] as DashboardServeState | undefined;
}
function remember(state: DashboardServeState): DashboardServeState {
	(globalThis as Record<string, unknown>)[STATE_KEY] = state;
	return state;
}

/** Read the route from ORIGIN and PORT. Null when ORIGIN is not a Tailscale HTTPS address. */
export function dashboardRoute(env: Record<string, string | undefined>): DashboardRoute | null {
	let origin: URL;
	try {
		origin = new URL(env.ORIGIN ?? '');
	} catch {
		return null;
	}
	if (origin.protocol !== 'https:' || !/^[a-z0-9.-]+\.ts\.net$/.test(origin.hostname)) return null;
	const upstream = Number(env.PORT || '3000');
	const port = Number(origin.port || '443');
	if (!Number.isInteger(upstream) || upstream < 1 || upstream > 65535) return null;
	return { hostname: origin.hostname, port, upstream };
}

/** The exact entries of the DevHarbour route in the Serve configuration. */
function expected(route: DashboardRoute) {
	return {
		key: `${route.hostname}:${route.port}`,
		tcp: { HTTPS: true },
		web: { Handlers: { '/': { Proxy: `http://127.0.0.1:${route.upstream}` } } }
	};
}

/** True when the configuration holds exactly the DevHarbour route on its port. */
export function hasDashboardRoute(config: ServeConfig, route: DashboardRoute): boolean {
	const want = expected(route);
	return (
		isDeepStrictEqual(config.TCP?.[route.port], want.tcp) &&
		isDeepStrictEqual(config.Web?.[want.key], want.web) &&
		!config.AllowFunnel?.[want.key]
	);
}

/** True when a route with the same target exists, also with `localhost` as the host. */
function servesSameTarget(config: ServeConfig, route: DashboardRoute): boolean {
	const web = config.Web?.[`${route.hostname}:${route.port}`] as
		| { Handlers?: Record<string, { Proxy?: string }> }
		| undefined;
	const proxy = web?.Handlers?.['/']?.Proxy;
	return (
		proxy === `http://127.0.0.1:${route.upstream}` || proxy === `http://localhost:${route.upstream}`
	);
}

/** Read a valid journal entry. A missing or malformed journal gives undefined. */
async function readJournal(path: string): Promise<DashboardRoute | undefined> {
	try {
		const value = JSON.parse(await readFile(path, 'utf8')) as DashboardRoute;
		if (
			typeof value?.hostname === 'string' &&
			/^[a-z0-9.-]+\.ts\.net$/.test(value.hostname) &&
			[value.port, value.upstream].every((n) => Number.isInteger(n) && n >= 1 && n <= 65535)
		)
			return { hostname: value.hostname, port: value.port, upstream: value.upstream };
	} catch {
		/* No journal. */
	}
	return undefined;
}

/** Remove the recorded route, but only while it is exactly what DevHarbour wrote. */
async function retire(client: Client, route: DashboardRoute): Promise<void> {
	await client.update((config) => {
		if (!hasDashboardRoute(config, route)) return null;
		delete config.TCP?.[route.port];
		delete config.Web?.[expected(route).key];
		return config;
	});
}

/**
 * Serve DevHarbour on its Tailscale HTTPS port. Call after the web listener is bound.
 * This never throws: a failure is recorded, and DevHarbour starts without the route.
 */
export async function startDashboardServe(
	client: Client,
	route: DashboardRoute | null,
	journal = DASHBOARD_SERVE_JOURNAL
): Promise<{ state?: DashboardServeState; close: () => Promise<void> }> {
	let owned: DashboardRoute | undefined;
	let result: DashboardServeState | undefined;
	const url = route ? `https://${route.hostname}${route.port === 443 ? '' : `:${route.port}`}` : '';
	try {
		// A route of an earlier run can remain after a crash. Remove it before the new one.
		const previous = await readJournal(journal);
		if (previous) {
			await retire(client, previous);
			await rm(journal, { force: true });
		}
		if (!route) return { close: async () => {} };
		let outcome = 'serving' as DashboardServeState['state'];
		await client.update(async (config) => {
			if (servesSameTarget(config, route)) {
				outcome = 'existing';
				return null;
			}
			try {
				allocateServePort(config, route.port, route.port);
			} catch {
				outcome = 'conflict';
				return null;
			}
			// Record the intent first, so that a lost response still leaves an owner.
			await writeFile(`${journal}.tmp`, JSON.stringify(route), { mode: 0o600 });
			await rename(`${journal}.tmp`, journal);
			owned = route;
			const want = expected(route);
			config.TCP = { ...config.TCP, [route.port]: want.tcp };
			config.Web = { ...config.Web, [want.key]: want.web };
			return config;
		});
		const messages: Record<DashboardServeState['state'], string> = {
			serving: `DevHarbour serves itself on ${url} and removes the route when it stops.`,
			existing: `A route that you made already serves DevHarbour on ${url}. DevHarbour does not change it.`,
			conflict: `HTTPS port ${route.port} of this host serves something else, so DevHarbour is not reachable on ${url}. Remove that route with: tailscale serve --https=${route.port} off`,
			failed: ''
		};
		result = remember({ state: outcome, url, message: messages[outcome] });
	} catch {
		result = remember({
			state: 'failed',
			url,
			message:
				'DevHarbour could not change Tailscale Serve. Check that your account is the Tailscale operator of this host.'
		});
	}
	return {
		state: result,
		async close() {
			if (!owned) return;
			const mine = owned;
			owned = undefined;
			await retire(client, mine);
			await rm(journal, { force: true });
		}
	};
}

/** One row of the routes table. */
export interface TailscaleRouteRow {
	port: number;
	host: string;
	path: string;
	target: string;
	reach: 'tailnet' | 'internet';
	owner: 'devharbour' | 'you';
	purpose: string;
}

export interface RouteOwnership {
	dashboard?: DashboardRoute;
	/** HTTPS port of the public MCP route that DevHarbour made. */
	mcpPort?: number;
	/** Inclusive port range that DevHarbour uses for services in containers. */
	serviceRange?: [number, number];
}

/** List every route of a Serve configuration, including foreground sessions. */
export function describeRoutes(
	config: ServeConfig,
	ownership: RouteOwnership = {}
): TailscaleRouteRow[] {
	const rows: TailscaleRouteRow[] = [];
	const classify = (port: number, host: string): Pick<TailscaleRouteRow, 'owner' | 'purpose'> => {
		const d = ownership.dashboard;
		if (d && d.port === port && d.hostname === host && hasDashboardRoute(config, d))
			return { owner: 'devharbour', purpose: 'DevHarbour' };
		if (ownership.mcpPort === port) return { owner: 'devharbour', purpose: 'MCP server' };
		const range = ownership.serviceRange;
		if (range && port >= range[0] && port <= range[1])
			return { owner: 'devharbour', purpose: 'Service in a container' };
		return { owner: 'you', purpose: '' };
	};
	const scan = (scope: ServeConfig) => {
		const funnel = (scope.AllowFunnel ?? {}) as Record<string, unknown>;
		const seen = new Set<number>();
		for (const [key, value] of Object.entries((scope.Web ?? {}) as Record<string, unknown>)) {
			const split = key.lastIndexOf(':');
			const host = key.slice(0, split);
			const port = Number(key.slice(split + 1));
			if (!Number.isInteger(port)) continue;
			seen.add(port);
			const handlers =
				(value as { Handlers?: Record<string, Record<string, unknown>> })?.Handlers ?? {};
			for (const [path, handler] of Object.entries(handlers)) {
				const target =
					typeof handler?.Proxy === 'string'
						? handler.Proxy
						: typeof handler?.Path === 'string'
							? `files: ${handler.Path}`
							: 'text';
				rows.push({
					port,
					host,
					path,
					target,
					reach: funnel[key] === true ? 'internet' : 'tailnet',
					...classify(port, host)
				});
			}
		}
		for (const [key, value] of Object.entries((scope.TCP ?? {}) as Record<string, unknown>)) {
			const port = Number(key);
			const forward = (value as { TCPForward?: unknown })?.TCPForward;
			if (!Number.isInteger(port) || seen.has(port) || typeof forward !== 'string') continue;
			rows.push({
				port,
				host: '',
				path: '',
				target: `tcp: ${forward}`,
				reach: 'tailnet',
				...classify(port, '')
			});
		}
		for (const child of Object.values(scope.Foreground ?? {})) scan(child);
	};
	scan(config);
	return rows.sort((a, b) => a.port - b.port || a.path.localeCompare(b.path));
}

/** GET one LocalAPI path over the tailscaled socket. A failure gives undefined. */
export function readLocalApi(socketPath: string, path: string): Promise<unknown | undefined> {
	return new Promise((resolve) => {
		const req = request(
			{
				socketPath,
				path,
				method: 'GET',
				signal: AbortSignal.timeout(5000),
				headers: { Host: 'local-tailscaled.sock' }
			},
			(response) => {
				const chunks: Buffer[] = [];
				let size = 0;
				response.on('data', (chunk: Buffer) => {
					size += chunk.length;
					if (size > 1_048_576) req.destroy();
					else chunks.push(chunk);
				});
				response.on('error', () => resolve(undefined));
				response.on('end', () => {
					if (response.statusCode !== 200) return resolve(undefined);
					try {
						resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
					} catch {
						resolve(undefined);
					}
				});
			}
		);
		req.on('error', () => resolve(undefined));
		req.end();
	});
}

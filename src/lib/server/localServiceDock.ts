/** Serve approved Docker services on isolated, authenticated HTTP loopback origins. */
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { isSessionValid, sessionTokenFromCookieHeader } from './auth.js';
import { safeRedirectTarget } from './requestPolicy.js';
import { createServiceGateway } from './serviceGateway.js';

const cookieName = '__Host-devharbour-local-app';
const handoffPath = '/.devharbour-app-session';
const maxSessions = 128;
const handoffMs = 30_000;
type Binding = { id: string; protocol: 'http' | 'https'; port: number };
type Resolve = (id: string, port: string) => Promise<Binding>;
type Options = {
	/** Extra headers for the loopback hop to a service that DevHarbour owns, by service ID. */
	upstreamHeaders?: (id: string) => Record<string, string> | undefined;
	/**
	 * Paths of the service worker scripts of a service that DevHarbour owns (the editor).
	 * Only these scripts can be registered. Their content must be public: Chromium sends no
	 * partitioned cookie with the script request, so the app session is not checked for it.
	 */
	workerScripts?: (id: string) => RegExp | undefined;
};
type Runtime = ReturnType<typeof createLocalServiceDock>;
const shared = globalThis as typeof globalThis & { __devharbourLocalDock?: Runtime };

/** Share the production runtime with the separately bundled SvelteKit route. */
export function localServiceDock() {
	return shared.__devharbourLocalDock;
}

/** Start local mode only from the custom server. */
export function startLocalServiceDock(port: number, resolve: Resolve, options: Options = {}) {
	return (shared.__devharbourLocalDock = createLocalServiceDock(port, resolve, options));
}

/** Read a single host-only cookie without accepting an ambiguous duplicate. */
function appCookie(header: string | undefined) {
	const matches = header
		?.split(';')
		.map((part) => part.trim())
		.filter((part) => part.startsWith(`${cookieName}=`));
	return matches?.length === 1 ? matches[0].slice(cookieName.length + 1) : undefined;
}

/** Return an uncached error without passing the request to the dashboard. */
function deny(response: ServerResponse, status: number, message: string) {
	response.writeHead(status, {
		'cache-control': 'no-store',
		'content-type': 'text/plain; charset=utf-8'
	});
	response.end(message);
}

/** Create the host dispatcher. The caller must listen only on loopback. */
export function createLocalServiceDock(
	dashboardPort: number,
	resolve: Resolve,
	options: Options = {}
) {
	const pending = new Map<
		string,
		{
			host: string;
			id: string;
			port: string;
			start: string;
			dashboard: string;
			dashboardSession: string;
			binding: Binding;
			expires: number;
		}
	>();
	const sessions = new Map<
		string,
		{
			id: string;
			host: string;
			dashboardSession: string;
			gateway: ReturnType<typeof createServiceGateway>;
		}
	>();
	const authority = (host: string) => (dashboardPort === 80 ? host : `${host}:${dashboardPort}`);
	const localHosts = new Set(['localhost', '127.0.0.1'].map(authority));
	const isDashboard = (request: IncomingMessage) => localHosts.has(request.headers.host ?? '');

	/** Issue a short-lived, one-use handoff to a single app on this dashboard. */
	async function launch(
		dashboard: URL,
		id: string,
		port: string,
		start: string,
		cookie: string | undefined,
		mint: boolean
	) {
		const dashboardSession = sessionTokenFromCookieHeader(cookie);
		if (
			dashboard.protocol !== 'http:' ||
			!localHosts.has(dashboard.host) ||
			!dashboardSession ||
			!isSessionValid(dashboardSession, false)
		)
			throw new Error('Local app viewing requires an authenticated loopback dashboard.');
		const binding = await resolve(id, port);
		const suffix = createHash('sha256')
			.update(`${binding.id}:${port}:${binding.port}:${binding.protocol}`)
			.digest('hex')
			.slice(0, 32);
		const host = authority(`app-${suffix}.devharbour.localhost`);
		if (!mint) return new URL(`http://${host}/`);
		for (const [token, entry] of pending) if (entry.expires <= Date.now()) pending.delete(token);
		if (pending.size >= maxSessions) throw new Error('Too many pending app launches.');
		const token = randomBytes(32).toString('hex');
		pending.set(token, {
			host,
			id: binding.id,
			port,
			start: safeRedirectTarget(start),
			dashboard: dashboard.origin,
			dashboardSession,
			binding,
			expires: Date.now() + handoffMs
		});
		return new URL(`http://${host}${handoffPath}?${token}`);
	}

	/** Exchange the handoff for a distinct app session, then navigate within the app origin. */
	function bootstrap(request: IncomingMessage, response: ServerResponse, key: string) {
		const entry = pending.get(key);
		if (
			request.method !== 'GET' ||
			request.headers['sec-fetch-dest'] !== 'iframe' ||
			!entry ||
			entry.host !== request.headers.host ||
			entry.expires <= Date.now() ||
			!isSessionValid(entry.dashboardSession, false)
		) {
			deny(response, 403, 'Open this app again from DevHarbour.');
			return;
		}
		pending.delete(key);
		for (const [token, session] of sessions)
			if (!isSessionValid(session.dashboardSession, false)) sessions.delete(token);
		const existing = [...sessions].find(
			([, value]) => value.host === entry.host && value.dashboardSession === entry.dashboardSession
		)?.[0];
		if (!existing && sessions.size >= maxSessions) {
			deny(response, 503, 'Too many active app sessions. Sign out and back in to reset them.');
			return;
		}
		const token = existing ?? randomBytes(32).toString('hex');
		const nonce = randomBytes(18).toString('base64');
		const origin = `http://${entry.host}`;
		const gateway = createServiceGateway({
			origin,
			inspect: async () => {
				throw new Error('Only isolated app targets are supported.');
			},
			authenticated: () => isSessionValid(entry.dashboardSession, false),
			rootService: {
				id: entry.id,
				port: entry.port,
				sessionCookie: cookieName,
				headers: () => options.upstreamHeaders?.(entry.id),
				resolve: async () => {
					const current = await resolve(entry.id, entry.port);
					if (current.port !== entry.binding.port || current.protocol !== entry.binding.protocol)
						throw new Error('Service binding changed.');
					return current;
				}
			}
		});
		sessions.set(token, {
			id: entry.id,
			host: entry.host,
			dashboardSession: entry.dashboardSession,
			gateway
		});
		// .localhost is potentially trustworthy in supported browsers, including for Secure cookies.
		response.writeHead(200, {
			'cache-control': 'no-store',
			'content-type': 'text/html; charset=utf-8',
			'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors ${entry.dashboard}; base-uri 'none'; form-action 'none'`,
			'referrer-policy': 'no-referrer',
			'set-cookie': `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`
		});
		const start = JSON.stringify(entry.start).replace(/</g, '\\u003c');
		response.end(
			`<!doctype html><title>DevHarbour app</title><script nonce="${nonce}">location.replace(${start})</script>`
		);
	}

	/** True when the request is for a registered worker script of a DevHarbour-owned service. */
	function workerScript(id: string, request: IncomingMessage) {
		return Boolean(
			request.method === 'GET' && options.workerScripts?.(id)?.test(request.url ?? '')
		);
	}

	/**
	 * Find the app of a worker script request that has no app cookie. The app must have a
	 * live session on this host. Only the browser can send the `Service-Worker` header.
	 */
	function workerSession(request: IncomingMessage) {
		if (
			request.headers['service-worker'] !== 'script' ||
			request.headers['sec-fetch-dest'] !== 'serviceworker' ||
			request.headers['sec-fetch-site'] !== 'same-origin'
		)
			return undefined;
		return [...sessions.values()].find(
			(value) =>
				value.host === request.headers.host &&
				isSessionValid(value.dashboardSession, false) &&
				workerScript(value.id, request)
		);
	}

	/** Accept only same-origin app requests with a live, host-bound dashboard lease. */
	function session(request: IncomingMessage, upgrade = false) {
		const token = appCookie(request.headers.cookie);
		const value = token && sessions.get(token);
		if (
			!value ||
			request.headers.host !== value.host ||
			!isSessionValid(value.dashboardSession, false) ||
			// A service worker outlives its app session. Only a known script can be registered.
			((request.headers['service-worker'] ||
				request.headers['sec-fetch-dest'] === 'serviceworker') &&
				!workerScript(value.id, request)) ||
			(request.headers.origin && request.headers.origin !== `http://${value.host}`) ||
			(upgrade
				? request.headers.origin !== `http://${value.host}`
				: request.headers['sec-fetch-site'] !== 'same-origin')
		)
			return undefined;
		return value;
	}

	/** End a live app stream when its dashboard session is revoked. */
	function watch(value: { dashboardSession: string }, stream: ServerResponse | Duplex) {
		const timer = setInterval(() => {
			if (!isSessionValid(value.dashboardSession, false)) stream.destroy();
		}, 5_000);
		timer.unref();
		stream.once('close', () => clearInterval(timer));
	}

	return {
		isDashboard,
		launch,
		handle(request: IncomingMessage, response: ServerResponse) {
			if (request.url?.startsWith(`${handoffPath}?`))
				return bootstrap(request, response, request.url.slice(handoffPath.length + 1));
			const value = session(request) ?? workerSession(request);
			if (!value)
				return deny(
					response,
					403,
					'Local app session unavailable. Reopen it from DevHarbour or use Open in new tab.'
				);
			watch(value, response);
			void value.gateway.handle(request, response);
		},
		upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
			const value = session(request, true);
			if (!value) {
				socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
				return;
			}
			watch(value, socket);
			void value.gateway.upgrade(request, socket, head);
		}
	};
}

/**
 * Brain startup: persistent credentials and an explicitly public Tailscale Funnel.
 * Only the dedicated MCP listener is published. ETag updates preserve other routes;
 * a durable intent and a process lock constrain recovery and cleanup to our route.
 */
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { mkdir, open, readFile, rename, rm, lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { hostname } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { brainSettings, type BrainSettings } from './gateway.js';
import { allocateServePort, type ServeConfig } from '../tailscaleServe.js';

type Client = {
	update: (
		merge: (config: ServeConfig) => ServeConfig | null | Promise<ServeConfig | null>
	) => Promise<ServeConfig>;
};
type Entry = { version: 1; hostname: string; port: number; upstream: number };
type Funnel = {
	hostname: string;
	port: number;
	upstream: number;
	stateFile: string;
};

const FUNNEL_PORTS_CAPABILITY = 'https://tailscale.com/cap/funnel-ports';

/** A display-safe preflight failure, without daemon bodies, credentials or peer information. */
function preflightError(message: string): Error {
	return new Error(`Brain Funnel preflight failed: ${message}`);
}

/**
 * Match Tailscale's HTTPS, funnel and port capability checks. Older daemons report
 * Capabilities; newer daemons use CapMap keys. Values in CapMap are not booleans.
 */
export function validateBrainFunnelStatus(
	value: unknown,
	settings: Pick<Funnel, 'hostname' | 'port'>
): void {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw preflightError('invalid Tailscale status response.');
	const status = value as Record<string, unknown>;
	if (status.BackendState !== 'Running')
		throw preflightError('Tailscale is not running and logged in. Check tailscale status.');
	if (!status.Self || typeof status.Self !== 'object' || Array.isArray(status.Self))
		throw preflightError('Tailscale did not report this node. Check tailscale status.');
	const self = status.Self as Record<string, unknown>;
	if (
		(self.Capabilities != null &&
			(!Array.isArray(self.Capabilities) ||
				!self.Capabilities.every((cap) => typeof cap === 'string'))) ||
		(self.CapMap != null && (typeof self.CapMap !== 'object' || Array.isArray(self.CapMap)))
	)
		throw preflightError('invalid node capability data from Tailscale.');
	const capabilities = new Set<string>([
		...((self.Capabilities ?? []) as string[]),
		...Object.keys(self.CapMap ?? {})
	]);
	const missing: string[] = [];
	if (!capabilities.has('funnel'))
		missing.push(
			'Funnel permission is missing for this node. Add the "funnel" node attribute ' +
				'for its user or tag in the Tailscale access-control policy. ' +
				'Tagged devices need a matching tag target. See https://tailscale.com/s/no-funnel.'
		);
	if (!capabilities.has('https'))
		missing.push('HTTPS is not enabled for this node/tailnet. See https://tailscale.com/s/https.');
	if (missing.length) throw preflightError(missing.join(' '));
	const dnsName =
		typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '').toLowerCase() : '';
	if (!dnsName || dnsName !== settings.hostname.toLowerCase())
		throw preflightError(
			"the --origin hostname does not match this node's Self.DNSName. " +
				'Use the hostname reported by tailscale status --json.'
		);
	const portCapabilities = [...capabilities].filter((cap) =>
		cap.startsWith(FUNNEL_PORTS_CAPABILITY)
	);
	const allowed = portCapabilities.some((cap) => {
		let parsed: URL;
		try {
			parsed = new URL(cap);
		} catch {
			return false;
		}
		if (
			`${parsed.origin}${parsed.pathname}` !== FUNNEL_PORTS_CAPABILITY ||
			parsed.username ||
			parsed.password ||
			parsed.hash
		)
			return false;
		return (parsed.searchParams.get('ports') ?? '').split(',').some((part) => {
			const range = /^([0-9]{1,5})(?:-([0-9]{1,5}))?$/.exec(part);
			if (!range) return false;
			const first = Number(range[1]);
			const last = Number(range[2] ?? range[1]);
			return (
				first >= 1 &&
				last <= 65535 &&
				first <= last &&
				settings.port >= first &&
				settings.port <= last
			);
		});
	});
	if (!allowed)
		throw preflightError(
			`port ${settings.port} is not allowed by this node's Funnel port capability. ` +
				'Check the tailnet policy and --brain-funnel-port; no route was created.'
		);
}

/**
 * Read status only through the explicitly mounted Unix socket. No CLI, remote URL,
 * policy update or Serve write. Bound the response and elapsed time, and fail closed.
 */
export async function preflightBrainFunnel(
	socketPath: string,
	settings: Pick<Funnel, 'hostname' | 'port'>
): Promise<void> {
	if (!isAbsolute(socketPath)) throw preflightError('the Tailscale socket path must be absolute.');
	const body = await new Promise<string>((resolve, reject) => {
		const req = request(
			{
				socketPath,
				path: '/localapi/v0/status?peers=false',
				method: 'GET',
				signal: AbortSignal.timeout(5000),
				headers: { Host: 'local-tailscaled.sock' }
			},
			(response) => {
				if (response.statusCode !== 200) {
					response.resume();
					reject(
						preflightError(
							`cannot read Tailscale status (HTTP ${response.statusCode}). ` +
								'Check the mounted socket and operator permissions.'
						)
					);
					return;
				}
				const chunks: Buffer[] = [];
				let size = 0;
				response.on('error', () =>
					reject(preflightError('Tailscale status response was interrupted.'))
				);
				response.on('aborted', () =>
					reject(preflightError('Tailscale status response was interrupted.'))
				);
				response.on('data', (chunk: Buffer) => {
					size += chunk.length;
					if (size > 1_048_576) {
						reject(preflightError('Tailscale status response exceeds 1 MiB.'));
						req.destroy();
						return;
					}
					chunks.push(chunk);
				});
				response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
			}
		);
		req.on('error', () =>
			reject(
				preflightError(
					'cannot read Tailscale status within 5 seconds. Check the mounted socket, ' +
						'daemon and operator permissions.'
				)
			)
		);
		req.end();
	});
	let status: unknown;
	try {
		status = JSON.parse(body);
	} catch {
		throw preflightError('Tailscale returned invalid status JSON.');
	}
	validateBrainFunnelStatus(status, settings);
}

/** Read strict boolean settings; a typo must not silently change public exposure. */
function enabled(value: string | undefined, name: string): boolean {
	if (value !== undefined && value !== '0' && value !== '1')
		throw new Error(`${name} must be 0 or 1`);
	return value === '1';
}

/** Create a private token once in the retained data volume; never overwrite an existing file. */
export async function prepareBrain(
	env: Record<string, string | undefined>,
	automaticFile = '/data/brain-mcp-token'
): Promise<BrainSettings | null> {
	const automatic = enabled(env.BRAIN_MCP_ENABLED, 'BRAIN_MCP_ENABLED');
	if (!automatic || env.BRAIN_MCP_TOKEN || env.BRAIN_MCP_TOKEN_FILE) return brainSettings(env);
	if (!isAbsolute(automaticFile)) throw new Error('Brain token path must be absolute');
	await mkdir(dirname(automaticFile), { recursive: true });
	try {
		const file = await open(automaticFile, 'wx', 0o600);
		try {
			await file.writeFile(`${randomBytes(32).toString('hex')}\n`);
			await file.sync();
		} finally {
			await file.close();
		}
	} catch (error) {
		if (!hasCode(error, 'EEXIST')) throw error;
	}
	const stat = await lstat(automaticFile);
	if (!stat.isFile() || (stat.mode & 0o077) !== 0)
		throw new Error('Brain token must be a private regular file (mode 600)');
	return brainSettings({ ...env, BRAIN_MCP_TOKEN_FILE: automaticFile });
}

/** Narrow filesystem errors without discarding other failures. */
function hasCode(error: unknown, code: string): boolean {
	return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
}

/** Validate Funnel before listeners or daemon writes. Never enable it through an inferred URL. */
export function brainFunnelSettings(
	env: Record<string, string | undefined>,
	brain: BrainSettings | null
): Funnel | null {
	if (!enabled(env.BRAIN_MCP_FUNNEL, 'BRAIN_MCP_FUNNEL')) return null;
	if (!brain || !env.TAILSCALE_SOCKET)
		throw new Error('Brain Funnel requires Brain access and an explicit Tailscale socket');
	const origin = new URL(env.ORIGIN ?? '');
	if (
		origin.protocol !== 'https:' ||
		origin.origin !== env.ORIGIN ||
		!/^[a-z0-9.-]+\.ts\.net$/.test(origin.hostname) ||
		origin.username ||
		origin.password
	)
		throw new Error('Brain Funnel requires an exact Tailscale HTTPS ORIGIN');
	const raw = env.BRAIN_MCP_FUNNEL_PORT ?? '10000';
	if (!['443', '8443', '10000'].includes(raw))
		throw new Error('Brain Funnel port must be 443, 8443 or 10000');
	const port = Number(raw);
	if (
		[
			Number(origin.port || '443'),
			Number(env.PORT || '3000'),
			Number(env.TAILSCALE_GATEWAY_PORT || '3003'),
			brain.port
		].includes(port)
	)
		throw new Error('Brain Funnel port conflicts with a dashboard or MCP listener');
	const range = /^(\d+)-(\d+)$/.exec(env.TAILSCALE_SERVE_PORTS ?? '8400-8499');
	if (!range || (port >= Number(range[1]) && port <= Number(range[2])))
		throw new Error('Brain Funnel port must be outside the service allocation range');
	return {
		hostname: origin.hostname,
		port,
		upstream: brain.port,
		stateFile: '/data/brain-funnel.json'
	};
}

/** Exact values we own in the daemon configuration. No extra metadata is sent to tailscaled. */
function expected(entry: Entry) {
	return {
		key: `${entry.hostname}:${entry.port}`,
		tcp: { HTTPS: true },
		web: { Handlers: { '/': { Proxy: `http://127.0.0.1:${entry.upstream}` } } }
	};
}

/** An operator edit or a shadowing scope transfers ownership away from this process. */
export function ownsBrainFunnel(config: ServeConfig, entry: Entry): boolean {
	const want = expected(entry);
	if (
		!isDeepStrictEqual(config.TCP?.[entry.port], want.tcp) ||
		!isDeepStrictEqual(config.Web?.[want.key], want.web) ||
		config.AllowFunnel?.[want.key] !== true ||
		Object.keys(config.Web ?? {}).some(
			(key) => key !== want.key && key.endsWith(`:${entry.port}`)
		) ||
		Object.keys(config.AllowFunnel ?? {}).some(
			(key) => key !== want.key && key.endsWith(`:${entry.port}`)
		)
	)
		return false;
	const occupied = (scope: ServeConfig): boolean => {
		if (
			Object.prototype.hasOwnProperty.call(scope.TCP ?? {}, String(entry.port)) ||
			['Web', 'AllowFunnel'].some((field) =>
				Object.keys((scope[field] ?? {}) as object).some((key) => key.endsWith(`:${entry.port}`))
			)
		)
			return true;
		return [...Object.values(scope.Foreground ?? {}), ...Object.values(scope.Services ?? {})].some(
			occupied
		);
	};
	return ![...Object.values(config.Foreground ?? {}), ...Object.values(config.Services ?? {})].some(
		occupied
	);
}

/** Reject malformed ownership records. Corrupt state never authorizes deletion. */
function parseEntry(value: unknown): Entry {
	const entry = value as Entry;
	if (
		!entry ||
		entry.version !== 1 ||
		!/^[a-z0-9.-]+\.ts\.net$/.test(entry.hostname) ||
		![443, 8443, 10000].includes(entry.port) ||
		!Number.isInteger(entry.upstream) ||
		entry.upstream < 1 ||
		entry.upstream > 65535
	)
		throw new Error('Invalid Brain Funnel journal; inspect it manually');
	return entry;
}

/** Linux process start ticks distinguish a live owner from a reused PID after a restart. */
async function processStart(pid: number): Promise<string> {
	const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
	return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}

/** Preserve a caught error's cause without requiring the ES2022 Error constructor overload. */
function causedError(message: string, cause: unknown): Error & { cause: unknown } {
	return Object.assign(new Error(message), { cause });
}

/** Lock the journal; refuse uncertain owners rather than touch another instance's route. */
async function acquireLock(path: string): Promise<() => Promise<void>> {
	await mkdir(dirname(path), { recursive: true });
	try {
		await mkdir(path);
	} catch (error) {
		if (!hasCode(error, 'EEXIST')) throw error;
		const owner = JSON.parse(await readFile(join(path, 'owner'), 'utf8')) as {
			host: string;
			pid: number;
			start: string;
		};
		if (owner.host !== hostname() || !Number.isInteger(owner.pid) || owner.pid < 1)
			throw causedError(
				'Brain Funnel journal locked by another instance; inspect it manually',
				error
			);
		let alive: boolean;
		try {
			alive = (await processStart(owner.pid)) === owner.start;
		} catch (lookup) {
			if (!hasCode(lookup, 'ENOENT')) throw lookup;
			// The owner process has ended, so its lock is stale.
			alive = false;
		}
		if (alive) throw causedError('Brain Funnel journal is already in use', error);
		await rm(path, { recursive: true });
		await mkdir(path);
	}
	const owner = await open(join(path, 'owner'), 'wx', 0o600);
	try {
		await owner.writeFile(
			JSON.stringify({ host: hostname(), pid: process.pid, start: await processStart(process.pid) })
		);
		await owner.sync();
	} finally {
		await owner.close();
	}
	return () => rm(path, { recursive: true });
}

/** Durable intent before a daemon write, including if the API response is lost. */
async function persist(path: string, entry: Entry): Promise<void> {
	const file = await open(`${path}.tmp`, 'w', 0o600);
	try {
		await file.writeFile(JSON.stringify(entry));
		await file.sync();
	} finally {
		await file.close();
	}
	await rename(`${path}.tmp`, path);
	const directory = await open(dirname(path), 'r');
	try {
		await directory.sync();
	} finally {
		await directory.close();
	}
}

/** Remove only the exact listener we recorded; preserve operator edits and unrelated routes. */
async function retire(client: Client, entry: Entry): Promise<void> {
	await client.update((config) => {
		if (!ownsBrainFunnel(config, entry)) return null;
		const want = expected(entry);
		delete config.TCP?.[entry.port];
		delete config.Web?.[want.key];
		delete config.AllowFunnel?.[want.key];
		return config;
	});
}

/**
 * Reconcile a retained intent, then opt into Funnel. Call only after the MCP listener binds.
 * Passing null recovers/removes a previous owned route without publishing a replacement.
 */
export async function startBrainFunnel(
	client: Client,
	settings: Funnel | null,
	stateFile = settings?.stateFile ?? '/data/brain-funnel.json'
): Promise<{ publicUrl?: string; close: () => Promise<void> }> {
	const unlock = await acquireLock(`${stateFile}.lock`);
	let entry: Entry | undefined;
	let attemptedWrite = false;
	try {
		let previous: Entry | undefined;
		try {
			previous = parseEntry(JSON.parse(await readFile(stateFile, 'utf8')));
		} catch (error) {
			if (!hasCode(error, 'ENOENT')) throw error;
		}
		if (previous) {
			await retire(client, previous);
			await rm(stateFile);
		}
		if (settings) {
			entry = {
				version: 1,
				hostname: settings.hostname,
				port: settings.port,
				upstream: settings.upstream
			};
			const intent = entry;
			await client.update(async (config) => {
				// Also checks foreground, services and disabled Funnel reservations. Never adopt an unowned entry.
				allocateServePort(config, intent.port, intent.port);
				await persist(stateFile, intent);
				attemptedWrite = true;
				const want = expected(intent);
				config.TCP = { ...config.TCP, [intent.port]: want.tcp };
				config.Web = { ...config.Web, [want.key]: want.web };
				config.AllowFunnel = { ...config.AllowFunnel, [want.key]: true };
				return config;
			});
		}
	} catch (error) {
		// The POST might have committed even when its response was lost. Retain intent on cleanup failure.
		try {
			if (entry && attemptedWrite) {
				await retire(client, entry);
				await rm(stateFile, { force: true });
			}
		} finally {
			await unlock();
		}
		throw error;
	}
	let closed = false;
	return {
		publicUrl: settings
			? `https://${settings.hostname}${settings.port === 443 ? '' : `:${settings.port}`}/mcp`
			: undefined,
		async close() {
			if (closed) return;
			closed = true;
			try {
				if (entry) {
					await retire(client, entry);
					await rm(stateFile, { force: true });
				}
			} finally {
				await unlock();
			}
		}
	};
}

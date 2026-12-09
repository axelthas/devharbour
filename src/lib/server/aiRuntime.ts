/** Own one foreground OpenCode server and an OpenChamber client of that exact server. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aiDirectory } from './aiPaths.js';
import { scratchOf } from './agentSessions.js';
import { validAiId, type AiRequest } from './aiSessions.js';
import { terminateTerminalTree } from './terminalProcesses.js';
import { dashboardFrameAncestors } from './frameAncestors.js';
import { freeModelsSwitch, inlineConfig, withDefaultPlugins, withModelPolicy } from './aiConfig.js';

type State = 'starting' | 'ready' | 'failed' | 'stopped';
type Runtime = {
	id: string;
	state: State;
	message: string;
	chamberPort: number;
	open: (request: AiRequest) => Promise<{ path: string; terminalId?: string }>;
	close: () => Promise<void>;
	chatFetch: (path: string, init?: RequestInit) => Promise<Response>;
};
const shared = globalThis as typeof globalThis & { __dashboardAi?: Runtime };
const storage = '/dashboard-ai';
const workspace = () => process.env.WORKSPACE_ROOT ?? '/workspaces';

/** Never give coding processes dashboard credentials, editor hooks or Node preload hooks. */
export function aiEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(
			([key]) =>
				!key.startsWith('DASHBOARD_') &&
				!key.startsWith('VSCODE_') &&
				![
					'NODE_OPTIONS',
					'NODE_INSPECT_RESUME_ON_START',
					'GIT_ASKPASS',
					'BROWSER',
					'TERM_PROGRAM',
					'TERM_PROGRAM_VERSION'
				].includes(key)
		)
	);
}

/** Return status only, never passwords or internal endpoints. Shared across server bundles. */
export function aiStatus() {
	const runtime = shared.__dashboardAi;
	return {
		enabled: Boolean(runtime),
		state: runtime?.state ?? 'stopped',
		message: runtime?.message ?? 'Use the production launcher.'
	};
}

/** Register only the exact owned process in the existing authenticated Tailscale gateway. */
export function inspectAi(id: string) {
	const runtime = shared.__dashboardAi;
	if (!runtime || id !== runtime.id) return undefined;
	return {
		Id: runtime.id,
		State: { Running: runtime.state === 'ready' },
		NetworkSettings: {
			Ports: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: String(runtime.chamberPort) }] }
		}
	};
}

/** Derive a service URL only from the live runtime and server configuration. */
export async function aiWebOrigin(
	dashboard: URL,
	ensure: (id: string, port: string) => Promise<string>
) {
	const runtime = shared.__dashboardAi;
	if (!runtime || runtime.state !== 'ready') throw new Error('AI services are not ready.');
	if (process.env.TAILSCALE_SOCKET) return ensure(runtime.id, '3000');
	const target = new URL(process.env.OPENCHAMBER_PUBLIC_ORIGIN ?? dashboard.origin);
	if (!process.env.OPENCHAMBER_PUBLIC_ORIGIN) target.port = process.env.AI_PUBLIC_PORT ?? '3002';
	if (
		!['http:', 'https:'].includes(target.protocol) ||
		target.username ||
		target.password ||
		target.pathname !== '/' ||
		target.search ||
		target.hash ||
		target.origin === dashboard.origin
	)
		throw new Error('Configure a separate OPENCHAMBER_PUBLIC_ORIGIN.');
	return target.origin;
}

/** All mutations run behind normal dashboard authentication and Origin policy. */
export function openAi(request: AiRequest) {
	if (!shared.__dashboardAi) throw new Error('AI services are disabled.');
	return shared.__dashboardAi.open(request);
}

/** Call the owned loopback runtime without exposing its endpoint or password to the browser.
 * Callers must construct an allowlisted API path and must never forward browser headers. */
export function fetchAiChat(path: string, init?: RequestInit) {
	const runtime = shared.__dashboardAi;
	if (!runtime || runtime.state !== 'ready') throw new Error('AI services are not ready.');
	return runtime.chatFetch(path, init);
}

/** Choose a host-loopback port without colliding with a host OpenCode instance. */
async function availablePort(): Promise<number> {
	const listener = createServer();
	await new Promise<void>((resolve, reject) => {
		listener.once('error', reject);
		listener.listen(0, '127.0.0.1', resolve);
	});
	const address = listener.address();
	await new Promise<void>((resolve) => listener.close(() => resolve()));
	if (!address || typeof address === 'string') throw new Error('Cannot allocate AI port.');
	return address.port;
}

/** Verify the password and v2 API, not just an arbitrary listener's HTTP response. */
export async function waitForAi(
	child: ChildProcess,
	url: string,
	headers: Record<string, string>,
	stopping: () => boolean,
	timeout = 60_000
) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (stopping() || !child.pid || child.exitCode !== null || child.signalCode !== null)
			throw new Error('AI process stopped before readiness.');
		try {
			const response = await fetch(url, { headers, signal: AbortSignal.timeout(1000) });
			await response.body?.cancel();
			if (response.ok) return;
		} catch {
			// Retry within the startup deadline; never spawn a replacement process.
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error('AI readiness timed out.');
}

/** Start once; preserve conversations on disk and fail closed on process failure. */
export function startAi(mcp?: { url: string; token: string }) {
	if (process.env.AI_ENABLED !== '1' || shared.__dashboardAi) return null;
	const children: ChildProcess[] = [];
	let closing = false;
	let endpoint = '';
	let password = '';
	let privateDirectory = '';
	const launches = new Map<
		string,
		{ key: string; result: Promise<{ path: string; terminalId?: string }> }
	>();
	const runtime: Runtime = {
		id: randomBytes(32).toString('hex'),
		state: 'starting',
		message: '',
		chamberPort: 0,
		async chatFetch(path, init = {}) {
			if (runtime.state !== 'ready' || !endpoint || !password)
				throw new Error('AI services are not ready.');
			if (!path.startsWith('/api/') || path.startsWith('//')) throw new Error('Invalid AI path.');
			const target = new URL(path, endpoint);
			if (target.origin !== endpoint) throw new Error('Invalid AI path.');
			const headers = new Headers(init.headers);
			headers.set(
				'Authorization',
				`Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
			);
			return fetch(target, { ...init, headers, redirect: 'error' });
		},
		async open(request) {
			if (!validAiId(request.launch)) throw new Error('Invalid AI window identity.');
			if (runtime.state !== 'ready')
				throw new Error('AI services are not ready. Check container logs.');
			// An Agent session opens in its scratch folder, never in the workspace.
			const path = request.session
				? await scratchOf(request.path)
				: await aiDirectory(workspace(), request.path);
			const key = JSON.stringify({ ...request, path });
			const existing = launches.get(request.launch);
			if (existing) {
				if (existing.key !== key) throw new Error('AI window identity already used.');
				return existing.result;
			}
			if (launches.size >= 512)
				throw new Error('AI window capacity reached. Restart the dashboard.');
			const operation = (async () => {
				if (runtime.state !== 'ready') throw new Error('AI services stopped during launch.');
				if (request.tool === 'openchamber') return { path };
				const { createPersistentSession } = await import('./terminal.js');
				if (runtime.state !== 'ready') throw new Error('AI services stopped during launch.');
				const terminalId = `ai-${request.launch}`;
				createPersistentSession(terminalId, undefined, path, {
					name: request.session ? 'OpenCode: Agent session' : `OpenCode: ${path.split('/').pop()}`,
					executable: {
						file: '/opt/dashboard-tools/bin/opencode',
						args: request.session ? ['--session', request.session, path] : [path]
					}
				});
				return { path, terminalId };
			})();
			launches.set(request.launch, { key, result: operation });
			return operation;
		},
		async close() {
			closing = true;
			runtime.state = 'stopped';
			await rm(join(storage, 'server-url'), { force: true });
			await Promise.all(
				children.map(async (child) => {
					if (child.pid && child.exitCode === null && child.signalCode === null)
						await terminateTerminalTree(child.pid);
				})
			);
			if (privateDirectory) await rm(privateDirectory, { recursive: true, force: true });
		}
	};
	shared.__dashboardAi = runtime;
	/** Every child is tracked before readiness and gets the same filtered environment. */
	function launch(command: string, args: string[], extra: NodeJS.ProcessEnv) {
		const child = spawn(command, args, {
			cwd: workspace(),
			env: { ...aiEnvironment(process.env), ...extra },
			stdio: ['ignore', 'inherit', 'inherit'],
			detached: true
		});
		children.push(child);
		const failed = () => {
			if (closing) return;
			runtime.state = 'failed';
			runtime.message = 'An AI service stopped. Check container logs, then restart the dashboard.';
			void runtime
				.close()
				.catch(() => {})
				.finally(() => {
					runtime.state = 'failed';
				});
		};
		child.once('error', failed);
		child.once('exit', failed);
		return child;
	}
	const starting = (async () => {
		try {
			await mkdir(storage, { recursive: true, mode: 0o700 });
			await rm(join(storage, 'server-url'), { force: true });
			password = randomBytes(32).toString('base64url');
			await writeFile(join(storage, 'server-password'), password, { mode: 0o600 });
			const port = await availablePort();
			if (closing) return;
			endpoint = `http://127.0.0.1:${port}`;
			const configured = inlineConfig(process.env.OPENCODE_CONFIG_CONTENT);
			const config: Record<string, unknown> = withModelPolicy({
				...configured,
				plugins: withDefaultPlugins(configured.plugins)
			});
			if (mcp) {
				// This directory is owned by this runtime only. Do not overwrite user configuration.
				privateDirectory = await mkdtemp(join(storage, 'runtime-mcp-'));
				const tokenFile = join(privateDirectory, 'token');
				await writeFile(tokenFile, mcp.token, { mode: 0o600, flag: 'wx' });
				const existing = configured.mcp;
				if (
					existing !== undefined &&
					(!existing || typeof existing !== 'object' || Array.isArray(existing))
				)
					throw new Error('Invalid OpenCode MCP configuration.');
				const existingMcp = (existing ?? {}) as Record<string, unknown>;
				const servers = existingMcp.servers;
				if (
					servers !== undefined &&
					(!servers || typeof servers !== 'object' || Array.isArray(servers))
				)
					throw new Error('Invalid OpenCode MCP server configuration.');
				config.mcp = {
					...existingMcp,
					servers: {
						...(servers ?? {}),
						devharbour: {
							type: 'remote',
							url: mcp.url,
							oauth: false,
							protocol: 'legacy',
							codemode: false,
							headers: { Authorization: `Bearer {file:${tokenFile}}` }
						}
					}
				};
			}
			const mcpConfig: NodeJS.ProcessEnv = {
				OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
				OPENCODE_DISABLE_FREE_MODELS: freeModelsSwitch()
			};
			if (closing) return;
			const code = launch(
				`${process.env.HOME}/.opencode/bin/opencode`,
				['serve', '--hostname', '127.0.0.1', '--port', String(port)],
				{ ...mcpConfig, OPENCODE_PASSWORD: password, OPENCODE_SERVER_PASSWORD: password }
			);
			await waitForAi(
				code,
				`${endpoint}/api/info`,
				{ Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
				() => closing
			);
			if (closing) return;
			await writeFile(join(storage, 'server-url'), endpoint, { mode: 0o600 });
			// Match devcontainer launch configuration. Keep the internal API credential separate.
			let uiPassword = process.env.OPENCODE_PASSWORD || process.env.OPENCHAMBER_UI_PASSWORD;
			if (!uiPassword) {
				try {
					uiPassword = await readFile(join(storage, 'ui-password'), 'utf8');
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
				}
			}
			uiPassword ||= randomBytes(24).toString('base64url');
			await writeFile(join(storage, 'ui-password'), uiPassword, { mode: 0o600 });
			runtime.chamberPort = process.env.TAILSCALE_SOCKET
				? await availablePort()
				: process.env.LOCAL_SERVICE_DOCK === '1'
					? Number(process.env.AI_PUBLIC_PORT ?? '3002')
					: 3002;
			if (closing) return;
			const chamber = launch(
				'openchamber',
				[
					'serve',
					'--foreground',
					'--host',
					process.env.TAILSCALE_SOCKET || process.env.LOCAL_SERVICE_DOCK === '1'
						? '127.0.0.1'
						: '0.0.0.0',
					'--port',
					String(runtime.chamberPort)
				],
				{
					OPENCODE_HOST: endpoint,
					OPENCODE_PORT: String(port),
					OPENCODE_SKIP_START: 'true',
					OPENCODE_PASSWORD: password,
					OPENCODE_SERVER_PASSWORD: password,
					OPENCHAMBER_UI_PASSWORD: uiPassword,
					OPENCHAMBER_RELAY_HOST: 'off',
					// The dashboard origin is authoritative, including over env-file overrides.
					OPENCHAMBER_FRAME_ANCESTORS: dashboardFrameAncestors()
				}
			);
			await waitForAi(chamber, `http://127.0.0.1:${runtime.chamberPort}/`, {}, () => closing);
			if (!closing) runtime.state = 'ready';
		} catch (error) {
			if (closing) return;
			console.error(
				'[ai] Startup failed:',
				error instanceof Error ? error.message : 'unknown error'
			);
			runtime.message = 'AI startup failed. Check container logs, then restart the dashboard.';
			await runtime.close().catch(() => {});
			runtime.state = 'failed';
		}
	})();
	return {
		async close() {
			await runtime.close();
			await starting;
			await runtime.close();
		}
	};
}

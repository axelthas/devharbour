/**
 * Tailscale overview for Settings: is the host ready, what does DevHarbour serve, and
 * which Serve and Funnel routes exist on the host.
 *
 * With Tailscale access on, DevHarbour reads the mounted tailscaled socket. With it off,
 * the socket is not mounted, so a short-lived helper container of the same image reads
 * it. The helper only reads: it runs as the operator, without network and capabilities.
 */
import { readFile } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { Writable } from 'node:stream';
import docker from './docker';
import {
	dashboardRoute,
	dashboardServeState,
	describeRoutes,
	readLocalApi,
	type DashboardServeState,
	type TailscaleRouteRow
} from './tailscaleDashboard';
import type { ServeConfig } from './tailscaleServe';

export const HOST_TAILSCALE_SOCKET = '/var/run/tailscale/tailscaled.sock';
const PROBE_TIMEOUT_MS = 20_000;

/** One readiness check of the host, with the fix when it fails. */
export interface TailscaleCheck {
	id: 'running' | 'signed-in' | 'operator' | 'https';
	label: string;
	ok: boolean;
	detail: string;
	/** A command that the operator runs on the host. */
	command?: string;
	link?: string;
}

export interface TailscaleProbe {
	/** False when the tailscaled socket does not answer. */
	reachable: boolean;
	/** True when DevHarbour could not run the helper to check the socket. */
	helperUnavailable?: boolean;
	status?: unknown;
	prefs?: unknown;
	serveConfig?: unknown;
}

export interface TailscaleOverview {
	/** True when DevHarbour runs with Tailscale access. */
	enabled: boolean;
	checks: TailscaleCheck[];
	ready: boolean;
	/** The address that Tailscale access would use, for example https://host.tailnet.ts.net. */
	suggestedOrigin: string;
	dashboard?: DashboardServeState;
	routes: TailscaleRouteRow[];
}

/** Read an object field as an object, or an empty object. */
function record(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** Evaluate the four checks in the order in which the operator fixes them. */
export function evaluateTailscale(
	probe: TailscaleProbe,
	hostUser: string
): { checks: TailscaleCheck[]; ready: boolean; dnsName: string } {
	if (probe.helperUnavailable) {
		return {
			checks: [
				{
					id: 'running',
					label: 'DevHarbour can check Tailscale on this host',
					ok: false,
					detail:
						'DevHarbour could not run the Docker check. Verify Tailscale on the host with tailscale status, then select Check again.'
				}
			],
			ready: false,
			dnsName: ''
		};
	}
	const status = record(probe.status);
	const self = record(status.Self);
	const prefs = record(probe.prefs);
	const dnsName =
		typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '').toLowerCase() : '';
	const capabilities = new Set<string>([
		...(Array.isArray(self.Capabilities) ? (self.Capabilities as string[]) : []),
		...Object.keys(record(self.CapMap))
	]);
	const certDomains = Array.isArray(status.CertDomains) ? status.CertDomains.length : 0;
	const signedIn = probe.reachable && status.BackendState === 'Running' && Boolean(dnsName);
	const operator = signedIn && prefs.OperatorUser === hostUser;
	const https = signedIn && (capabilities.has('https') || certDomains > 0);
	// The command is copied into a terminal, so an unusual user name is not inserted.
	const safeUser = /^[a-z_][a-z0-9_-]*$/i.test(hostUser) ? hostUser : '$USER';
	const checks: TailscaleCheck[] = [
		{
			id: 'running',
			label: 'Tailscale runs on this host',
			ok: probe.reachable,
			detail: probe.reachable
				? 'The Tailscale service answers.'
				: 'DevHarbour found no running Tailscale on the host. Install Tailscale, then start it.',
			...(probe.reachable ? {} : { link: 'https://tailscale.com/download/linux' })
		},
		{
			id: 'signed-in',
			label: 'This host is signed in to your tailnet',
			ok: signedIn,
			detail: signedIn ? `This host is ${dnsName}.` : 'Sign this host in to your tailnet.',
			...(signedIn || !probe.reachable ? {} : { command: 'sudo tailscale up' })
		},
		{
			id: 'operator',
			label: 'Your account may manage Tailscale without sudo',
			ok: operator,
			detail: operator
				? `${hostUser} is the Tailscale operator of this host.`
				: 'Tailscale lets one user account manage Serve without sudo: the operator. Run this command once on the host. It is the only Tailscale command that DevHarbour needs from you.',
			...(operator || !signedIn ? {} : { command: `sudo tailscale set --operator=${safeUser}` })
		},
		{
			id: 'https',
			label: 'HTTPS certificates are on for your tailnet',
			ok: https,
			detail: https
				? 'Tailscale can issue a certificate for this host.'
				: 'Turn on HTTPS certificates on the DNS page of the Tailscale admin console.',
			...(https || !signedIn ? {} : { link: 'https://tailscale.com/s/https' })
		}
	];
	return { checks, ready: checks.every((check) => check.ok), dnsName };
}

/** Read status, preferences and Serve configuration over a mounted socket. */
async function probeSocket(socket: string): Promise<TailscaleProbe> {
	const [status, prefs, serveConfig] = await Promise.all([
		readLocalApi(socket, '/localapi/v0/status?peers=false'),
		readLocalApi(socket, '/localapi/v0/prefs'),
		readLocalApi(socket, '/localapi/v0/serve-config')
	]);
	return { reachable: status !== undefined, status, prefs, serveConfig };
}

/** The script of the helper container: three LocalAPI reads, printed as one JSON line. */
const PROBE_SCRIPT = `
const http = require('node:http');
const read = (path) => new Promise((resolve) => {
  const r = http.request({ socketPath: ${JSON.stringify(HOST_TAILSCALE_SOCKET)}, path, headers: { Host: 'local-tailscaled.sock' }, timeout: 5000 }, (s) => {
    let text = ''; s.on('data', (b) => { if (text.length < 1048576) text += b; });
    s.on('end', () => { try { resolve(s.statusCode === 200 ? JSON.parse(text) : undefined); } catch { resolve(undefined); } });
  });
  r.on('timeout', () => r.destroy()); r.on('error', () => resolve(undefined)); r.end();
});
Promise.all(['/localapi/v0/status?peers=false', '/localapi/v0/prefs', '/localapi/v0/serve-config'].map(read))
  .then(([status, prefs, serveConfig]) => console.log('PROBE ' + JSON.stringify({ status, prefs, serveConfig })));
`;

/** Parse the helper output. Anything unexpected means that Tailscale did not answer. */
export function parseProbeOutput(output: string): TailscaleProbe {
	const line = output.split('\n').find((text) => text.startsWith('PROBE '));
	if (!line) return { reachable: false };
	try {
		const value = record(JSON.parse(line.slice(6)));
		return {
			reachable: value.status !== undefined && value.status !== null,
			status: value.status,
			prefs: value.prefs,
			serveConfig: value.serveConfig
		};
	} catch {
		return { reachable: false };
	}
}

/** Resolve the Docker identity of the running dashboard, not the network host. */
async function probeContainer(env: NodeJS.ProcessEnv): Promise<string> {
	if (env.LOCAL_SERVICE_DOCK !== '1') return hostname();
	// In local app mode Docker shares the host hostname. Settings is managed, so
	// use the same configured Docker name that live Settings operations use.
	const path = env.DEVHARBOUR_CONFIG;
	if (!path?.startsWith('/')) throw new Error('Managed DevHarbour configuration is unavailable');
	const { instanceName } = record(JSON.parse(await readFile(path, 'utf8')));
	if (typeof instanceName !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(instanceName)) {
		throw new Error('Managed DevHarbour instance name is invalid');
	}
	return instanceName;
}

/** Read the host socket through a helper container of the image of this DevHarbour. */
async function probeThroughDocker(env: NodeJS.ProcessEnv): Promise<TailscaleProbe> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const self = await docker.getContainer(await probeContainer(env)).inspect();
		const chunks: Buffer[] = [];
		const sink = new Writable({
			write(chunk: Buffer, _encoding, done) {
				chunks.push(chunk);
				done();
			}
		});
		const run = docker.run(self.Image, [], sink, {
			Entrypoint: ['node', '-e', PROBE_SCRIPT],
			Tty: true,
			User: `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
			NetworkDisabled: true,
			Labels: { 'devharbour.tailscale-probe': '1' },
			HostConfig: {
				AutoRemove: true,
				ReadonlyRootfs: true,
				CapDrop: ['ALL'],
				SecurityOpt: ['no-new-privileges:true'],
				// A bind mount of this type fails when the socket is missing. It creates nothing.
				Mounts: [{ Type: 'bind', Source: HOST_TAILSCALE_SOCKET, Target: HOST_TAILSCALE_SOCKET }]
			}
		});
		await Promise.race([
			run,
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error('timeout')), PROBE_TIMEOUT_MS);
			})
		]);
		return parseProbeOutput(Buffer.concat(chunks).toString('utf8'));
	} catch {
		return { reachable: false, helperUnavailable: true };
	} finally {
		clearTimeout(timer);
	}
}

/** The HTTPS port of the public MCP route that DevHarbour recorded, when one exists. */
async function recordedMcpPort(): Promise<number | undefined> {
	try {
		const port = JSON.parse(await readFile('/data/brain-funnel.json', 'utf8'))?.port;
		return Number.isInteger(port) ? port : undefined;
	} catch {
		return undefined;
	}
}

/** Gather the checks and the routes for the Tailscale section of Settings. */
export async function tailscaleOverview(
	env: NodeJS.ProcessEnv = process.env
): Promise<TailscaleOverview> {
	const socket = env.TAILSCALE_SOCKET;
	const probe = socket ? await probeSocket(socket) : await probeThroughDocker(env);
	const evaluation = evaluateTailscale(probe, env.HOST_USER || userInfo().username);
	const range = /^(\d+)-(\d+)$/.exec(env.TAILSCALE_SERVE_PORTS ?? '');
	const dashboard = dashboardServeState();
	const routes = describeRoutes(
		record(probe.serveConfig) as ServeConfig,
		socket
			? {
					dashboard:
						dashboard?.state === 'serving' ? (dashboardRoute(env) ?? undefined) : undefined,
					mcpPort: await recordedMcpPort(),
					serviceRange: range ? [Number(range[1]), Number(range[2])] : undefined
				}
			: {}
	);
	return {
		enabled: Boolean(socket),
		checks: evaluation.checks,
		ready: evaluation.ready,
		suggestedOrigin: evaluation.dnsName ? `https://${evaluation.dnsName}` : '',
		dashboard: socket ? dashboard : undefined,
		routes
	};
}

// Custom production entry point: HTTP, terminal WebSockets, and coordinated shutdown.
import { createServer } from 'node:http';
import { attachTerminalServer } from './lib/server/terminal.js';
import { attachBrainTerminalServer } from './lib/server/brainTerminal.js';
import { assertAuthConfigured, isCookieHeaderAuthenticated } from './lib/server/auth.js';
import {
	createRuntimeServiceGateway,
	resolveServicePorts,
	parseServiceProxyPorts
} from './lib/server/serviceGatewayRuntime.js';
import { readServiceOverrides } from './lib/server/serviceIdentities.js';
import { readDockPromotions } from './lib/server/dockPromotions.js';
import { serviceProtocol } from './lib/server/serviceProtocol.js';
import docker from './lib/server/docker.js';
import { allocateServePort, createServeConfigClient } from './lib/server/tailscaleServe.js';
import {
	serviceBinding,
	startTailscaleServices,
	tailscaleSettings
} from './lib/server/tailscaleServiceRuntime.js';
import { startLocalServiceDock } from './lib/server/localServiceDock.js';
import {
	ARTIFACT_SERVICE_PORT,
	artifactUpstreamHeaders,
	closeArtifactBridges,
	inspectArtifactBridge
} from './lib/server/artifacts/bridge.js';
import { publishFrameAncestors } from './lib/server/frameAncestors.js';
import { dashboardRoute, startDashboardServe } from './lib/server/tailscaleDashboard.js';
import { installShutdown } from './lib/server/shutdown.js';
import { startAi } from './lib/server/aiRuntime.js';
import {
	closeEditorBridges,
	EDITOR_SERVICE_PORT,
	editorUpstreamHeaders,
	editorWorkerScripts,
	inspectEditor
} from './lib/server/editor/sessions.js';
import { createBrainServer } from './lib/server/brain/gateway.js';
import { startLocalAiMcp } from './lib/server/brain/local.js';
import { resolveWebAppLaunchRunner } from './lib/server/artifacts/webapps.js';
import {
	handleArtifactMcp,
	handleLocalArtifactMcp,
	mcpUpstreams
} from './lib/server/artifacts/agentTools.js';
import { loadGatewayProviders } from './lib/server/brain/upstreamConfig.js';
import { closeAllBrowserSessions } from './lib/server/brain/browser.js';
import { stopAllExecutions } from './lib/server/brain/executions.js';
import {
	prepareBrain,
	brainFunnelSettings,
	preflightBrainFunnel,
	startBrainFunnel
} from './lib/server/brain/startup.js';
import { DASHBOARD_UPLOAD, dashboardUpload } from './lib/server/containerUploadHttp.js';
import { brainState } from './lib/server/brain/state.js';

const PORT = parseInt(process.env.PORT ?? '3000', 10);
// Devcontainer builds read the framing origins of this deployment through localEnv.
publishFrameAncestors();
assertAuthConfigured();
// Read the Brain MCP credential once, then remove it, so no child process inherits it.
const brain = await prepareBrain(process.env);
delete process.env.BRAIN_MCP_TOKEN;
const tailscale = tailscaleSettings(process.env);
const localDockEnabled = process.env.LOCAL_SERVICE_DOCK === '1';
if (
	localDockEnabled &&
	(tailscale ||
		process.env.ORIGIN ||
		process.env.HOST_HEADER ||
		process.env.PROTOCOL_HEADER ||
		process.env.SERVICE_PROXY_ENABLED === '1')
)
	throw new Error(
		'Local service dock requires direct loopback HTTP without proxy or Tailscale settings.'
	);
const localDock = localDockEnabled
	? startLocalServiceDock(
			PORT,
			async (id, port) => {
				// An editor session is a DevHarbour-owned HTTP bridge on loopback.
				const artifact = inspectArtifactBridge(id);
				if (artifact) {
					if (port !== ARTIFACT_SERVICE_PORT) throw new Error('Port is not enabled.');
					const binding = artifact.NetworkSettings.Ports[`${ARTIFACT_SERVICE_PORT}/tcp`];
					return { id: artifact.Id, protocol: 'http' as const, port: Number(binding[0].HostPort) };
				}
				const editor = inspectEditor(id);
				if (editor) {
					const binding = editor.NetworkSettings.Ports[`${EDITOR_SERVICE_PORT}/tcp`];
					if (port !== EDITOR_SERVICE_PORT) throw new Error('Port is not enabled.');
					return { id: editor.Id, protocol: 'http' as const, port: Number(binding[0].HostPort) };
				}
				const info = await docker.getContainer(id).inspect();
				const protocol = serviceProtocol(
					info,
					port,
					resolveServicePorts()[port],
					parseServiceProxyPorts(process.env.SERVICE_PROXY_PORTS)[port],
					await readServiceOverrides(),
					await readDockPromotions().catch(() => new Set<string>())
				);
				if (protocol !== 'http' && protocol !== 'https') throw new Error('Port is not enabled.');
				// With the setting on, DevHarbour reaches an all-interface publication on loopback.
				return {
					id: info.Id,
					protocol,
					port: serviceBinding(info, id, port, process.env.LOCAL_ALLOW_WILDCARD_BINDINGS === '1')
				};
			},
			{
				upstreamHeaders: (id) => artifactUpstreamHeaders(id) ?? editorUpstreamHeaders(id),
				// code-server webviews load their content through a service worker.
				workerScripts: editorWorkerScripts
			}
		)
	: null;
const funnelSettings = brainFunnelSettings(process.env, brain);
// Check permissions before any Serve cleanup, daemon writes, child processes or listeners.
if (tailscale && funnelSettings) await preflightBrainFunnel(tailscale.socket, funnelSettings);
const INTERNAL_PROTOCOL_HEADER = 'x-devcontainer-dashboard-protocol';
const proxyConfigured = Boolean(process.env.ORIGIN || process.env.PROTOCOL_HEADER);
if (!proxyConfigured) process.env.PROTOCOL_HEADER = INTERNAL_PROTOCOL_HEADER;
const tailscaleClient = createServeConfigClient(tailscale?.socket);
const tailscaleRuntime =
	tailscale && tailscaleClient
		? await startTailscaleServices({
				settings: tailscale,
				resolveArtifact: resolveWebAppLaunchRunner,
				client: tailscaleClient,
				allocate: allocateServePort,
				inspect: (id) => {
					const local = inspectArtifactBridge(id) ?? inspectEditor(id);
					return local ? Promise.resolve(local) : docker.getContainer(id).inspect();
				},
				authenticated: isCookieHeaderAuthenticated,
				ports: resolveServicePorts(),
				// An editor session is a DevHarbour-owned HTTP bridge on loopback.
				upstreamHeaders: (id) => artifactUpstreamHeaders(id) ?? editorUpstreamHeaders(id),
				// code-server webviews load their content through a service worker.
				workerScripts: editorWorkerScripts,
				resolveProtocol: async (info, port, policy) =>
					(inspectArtifactBridge(info.Id) && port === ARTIFACT_SERVICE_PORT) ||
					inspectEditor(info.Id)
						? 'http'
						: serviceProtocol(
								info,
								port,
								policy,
								parseServiceProxyPorts(process.env.SERVICE_PROXY_PORTS)[port],
								await readServiceOverrides(),
								await readDockPromotions().catch(() => new Set<string>())
							)
			})
		: null;
let ai: ReturnType<typeof startAi> = null;
let localAiMcp: Awaited<ReturnType<typeof startLocalAiMcp>> | null = null;
// @ts-expect-error: build output, types not available at source time
const { handler } = await import('./handler.js');
const serviceGateway = tailscale ? null : createRuntimeServiceGateway(`http://localhost:${PORT}`);
const server = createServer((request, response) => {
	if (localDock && !localDock.isDashboard(request)) {
		localDock.handle(request, response);
		return;
	}
	if (request.url === '/healthz' && (request.method === 'GET' || request.method === 'HEAD')) {
		response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
		response.end(request.method === 'HEAD' ? undefined : '{"status":"ready"}');
		return;
	}
	if (!proxyConfigured) request.headers[INTERNAL_PROTOCOL_HEADER] = 'http';
	if (serviceGateway?.matches(request.url)) {
		void serviceGateway.handle(request, response);
		return;
	}
	const upload = DASHBOARD_UPLOAD.exec(request.url ?? '');
	if (upload) {
		void dashboardUpload(request, response, upload[1]);
		return;
	}
	handler(request, response);
});
const dashboardUpgrades = localDock ? createServer() : server;
if (localDock)
	server.on('upgrade', (request, socket, head) => {
		if (!localDock.isDashboard(request)) localDock.upgrade(request, socket, head);
		else dashboardUpgrades.emit('upgrade', request, socket, head);
	});
dashboardUpgrades.on('upgrade', (request, socket, head) => {
	if (serviceGateway?.matches(request.url)) void serviceGateway.upgrade(request, socket, head);
});
attachTerminalServer(dashboardUpgrades);
// Brain terminal tabs use the dashboard's authenticated listener, never the MCP listener.
attachBrainTerminalServer(dashboardUpgrades);
// The MCP endpoint has its own listener, so publishing it never exposes the dashboard.
const brainServer = brain ? createBrainServer(brain, handleArtifactMcp) : null;
let funnel: Awaited<ReturnType<typeof startBrainFunnel>> | null = null;
let dashboardServe: Awaited<ReturnType<typeof startDashboardServe>> | null = null;
/** Close only the owned Funnel and all local resources, including on failed startup. */
async function closeResources() {
	// Editors keep running in their containers and stop when their idle time ends.
	closeEditorBridges();
	void closeArtifactBridges();
	if (brainServer) {
		brainServer.closeAllConnections();
		await new Promise<void>((resolve) => brainServer.close(() => resolve()));
	}
	await stopAllExecutions('The dashboard is shutting down');
	await closeAllBrowserSessions();
	try {
		// Remove the DevHarbour route first; a failure must not keep the other routes.
		await dashboardServe?.close().catch(() => {});
		await funnel?.close();
	} finally {
		try {
			await tailscaleRuntime?.close();
		} finally {
			try {
				await ai?.close();
			} finally {
				await localAiMcp?.close();
			}
		}
	}
}
// Discover approved upstreams in the background. Built-in tools are immediately available.
void loadGatewayProviders()
	.then((providers) => mcpUpstreams.replace(providers))
	.catch(() =>
		console.warn(
			'[mcp] Upstream configuration could not be loaded; built-in tools remain available.'
		)
	);
try {
	localAiMcp = await startLocalAiMcp(!brain, handleLocalArtifactMcp);
	ai = startAi(localAiMcp);
	if (brain && brainServer) {
		await new Promise<void>((resolve, reject) => {
			brainServer.once('error', reject);
			brainServer.listen(brain.port, tailscale || localDock ? '127.0.0.1' : '0.0.0.0', resolve);
		});
		console.log(`Brain MCP endpoint listening on port ${brain.port}`);
	}
	if (tailscaleClient) {
		// With Funnel disabled this also retires a previous owned route from the retained volume.
		funnel = await startBrainFunnel(tailscaleClient, funnelSettings);
		if (brainState.gateway && funnel.publicUrl) {
			brainState.gateway.publicUrl = funnel.publicUrl;
			console.log(`Brain MCP PUBLIC Funnel: ${funnel.publicUrl}`);
		}
	}
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(PORT, tailscale || localDock ? '127.0.0.1' : '0.0.0.0', resolve);
	});
	if (tailscaleClient) {
		// DevHarbour serves its own port on its Tailscale HTTPS address. This never throws.
		dashboardServe = await startDashboardServe(tailscaleClient, dashboardRoute(process.env));
		if (dashboardServe.state) console.log(`Tailscale: ${dashboardServe.state.message}`);
	}
} catch (error) {
	await closeResources();
	throw error;
}
installShutdown(server, closeResources);
console.log(`DevDashboard server running on port ${PORT}`);

/**
 * Dashboard data for the first render of the desktop page and the mobile interface.
 * Both interfaces read the same Docker, workspace and service-gateway state; only their
 * pages differ. Later updates come from the polling API routes.
 */
import { loadLiveSettings } from './liveSettings';
import { hostname } from 'node:os';
import { listDashboardContainers } from './containerDiscovery';
import { loadMergedWorkspaces, WORKSPACE_ROOT } from './workspaces';
import { isServiceProxyEnabled, resolveServicePorts } from './serviceGatewayRuntime';
import type { ServiceAccess, ServicePortPolicy } from '$lib/types';

/** The effective web-port policy; a malformed SERVICE_PROXY_PORTS hides web actions, not the page. */
function portPolicy(): ServicePortPolicy {
	try {
		return resolveServicePorts();
	} catch (error) {
		console.error('[services]', error instanceof Error ? error.message : 'Invalid port policy');
		return {};
	}
}

/** Read containers, workspaces, and service settings for one page render. */
export async function loadDashboardData() {
	const containers = await listDashboardContainers();

	loadLiveSettings();
	const raw = process.env.HOST_HOSTNAME ?? hostname();
	const hostName = raw.split('.')[0];
	const vscodeSshHost = process.env.VSCODE_SSH_HOST ?? '';

	const workspaces = await loadMergedWorkspaces();
	// Tailscale origins also serve OpenChamber on 3000; an explicit --gateway-ports value wins.
	const tailscale = Boolean(process.env.TAILSCALE_SOCKET);
	const servicePorts: ServicePortPolicy = {
		...(tailscale ? { '3000': 'http' } : {}),
		...portPolicy()
	};
	const serviceAccess: ServiceAccess = tailscale
		? 'https'
		: isServiceProxyEnabled()
			? 'gateway'
			: 'direct';

	return {
		containers,
		hostname: hostName,
		workspaces,
		workspaceRoot: WORKSPACE_ROOT,
		vscodeSshHost,
		serviceProxyEnabled: isServiceProxyEnabled(),
		servicePorts,
		serviceAccess
	};
}

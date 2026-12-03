import { isAppContainer } from './devcontainerIdentity';
/** Shared labels, icons and launch actions for a published service. */
import { BookOpen, Globe, LayoutDashboard, Map, Network, Server } from 'lucide-svelte';
import { getPortLabel, PORT_MAP } from './portConfig';
import { embedProfile, serviceViewerHref } from './serviceTargets';
import { validServicePort, type ServiceIdentity } from './serviceIdentity';
import type { ContainerData, ServiceAccess, ServicePortPolicy } from './types';

const icons = {
	web: Globe,
	map: Map,
	api: Network,
	docs: BookOpen,
	dashboard: LayoutDashboard,
	opencode: PORT_MAP['4096'].icon,
	openchamber: PORT_MAP['3000'].icon,
	novnc: PORT_MAP['6904'].icon,
	supervisor: PORT_MAP['9001'].icon
};

/** Pick the graphic from the configured app type instead of the port number. */
export function serviceGraphic(port: string, identity?: ServiceIdentity) {
	if (!identity)
		return {
			icon: PORT_MAP[port]?.icon ?? Server,
			accent: PORT_MAP[port]?.accentClass ?? '',
			name: getPortLabel(port)
		};
	return {
		icon: identity.protocol === 'off' ? Server : icons[identity.app],
		accent:
			identity.app === 'map'
				? 'text-[#5e8154] dark:text-[#a3be8c]'
				: 'text-[#46727c] dark:text-[#88c0d0]',
		name: identity.name
	};
}

/** Derive a direct URL only from a TCP host binding and the dashboard hostname. */
export function directServiceUrl(
	container: ContainerData,
	port: string,
	hostname: string,
	protocol: 'http' | 'https',
	path = '/'
) {
	const bindings = container.portBindings?.filter(
		(binding) => binding.protocol === 'tcp' && binding.containerPort === port
	);
	const matching = bindings?.filter(
		({ hostIp }) =>
			['', '0.0.0.0', '::', hostname, hostname.replace(/^\[|\]$/g, '')].includes(hostIp) ||
			(hostname === 'localhost' && ['127.0.0.1', '::1'].includes(hostIp))
	);
	const published = matching
		? [...new Set(matching.map((binding) => binding.hostPort))]
		: [container.ports[port]];
	if (published.length !== 1 || !validServicePort(published[0])) return;
	return `${protocol}://${hostname}:${published[0]}${path}`;
}

/** The viewer is preferred; explicit direct mode never silently uses the viewer. */
export function serviceActions(
	container: ContainerData,
	port: string,
	policy: ServicePortPolicy,
	access: ServiceAccess,
	hostname: string,
	identity = container.serviceIdentities?.[port]
) {
	const protocol = isAppContainer(container)
		? (container.serviceAppProtocols?.[port] ?? identity?.protocol ?? 'http')
		: (identity?.protocol ?? policy[port]);
	if (container.state !== 'running' || (protocol !== 'http' && protocol !== 'https')) return {};
	const rawDirect = directServiceUrl(container, port, hostname, protocol, identity?.path);
	const eligible =
		access === 'https'
			? policy[port] !== 'off' &&
				(isAppContainer(container) || Boolean(identity?.allowInViewer) || Boolean(policy[port]))
			: access === 'gateway' &&
				Boolean(policy[port] && policy[port] !== 'off') &&
				embedProfile(port).mode === 'prefix';
	const viewer = eligible
		? serviceViewerHref({
				containerId: container.id,
				containerPort: port,
				label: serviceGraphic(port, identity).name,
				containerName: container.name,
				projectName: container.projectName,
				workspacePath: container.localWorkspacePath,
				allPorts: container.ports
			})
		: undefined;
	const direct = access === 'https' && viewer ? `${viewer}&destination=direct` : rawDirect;
	return { viewer, direct, primary: identity?.launch === 'direct' ? direct : (viewer ?? direct) };
}

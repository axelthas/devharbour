import { dockPromotionKey, readDockPromotions } from './dockPromotions.js';
import {
	readServiceOverrides,
	resolveServiceIdentity,
	serviceOverrideKey
} from './serviceIdentities';
import { parseServiceProxyPorts, resolveServicePorts } from './serviceGatewayRuntime';
import { basename } from 'node:path';
import docker from './docker';
import { resolveContainerWorkspaceFolder } from './workspaces';
import { resolveNetworkPresets, resolveRemoteUser } from './devcontainerMetadata';
import { containerNetworks } from './networkData';
import { publishedBindings } from './publishedBindings';
import { isImageTag, SANDBOX_TAG_LABEL } from '$lib/imageReference';
import { isDevcontainer as classifyDevcontainer } from '$lib/devcontainerIdentity';
import type { ContainerData } from '$lib/types';

function cleanProjectName(rawName: string): string {
	return rawName
		.replace(/^\//, '')
		.replace(/^vsc-/, '')
		.replace(/-features-uid$/, '')
		.replace(/-uid$/, '')
		.replace(/-features$/, '')
		.replace(/-[a-f0-9]{64}$/, '');
}

/** Read devcontainers and Docker services from the daemon for initial load and polling. */
export async function listDashboardContainers(): Promise<ContainerData[]> {
	const [rawContainers, overrides, promotions] = await Promise.all([
		docker.listContainers({ all: true }),
		readServiceOverrides().catch(() => {
			console.error('[services] Cannot read service overrides');
			return {};
		}),
		readDockPromotions().catch(() => {
			console.error('[dock] Cannot read dock promotions');
			return new Set<string>();
		})
	]);
	let policy: ReturnType<typeof resolveServicePorts> = {};
	let explicitPolicy: ReturnType<typeof resolveServicePorts> = {};
	try {
		policy = resolveServicePorts();
		explicitPolicy = parseServiceProxyPorts(process.env.SERVICE_PROXY_PORTS);
	} catch {
		/* Invalid policy must not hide containers. */
	}
	if (process.env.TAILSCALE_SOCKET && policy['3000'] === undefined) policy['3000'] = 'http';

	// For stopped containers, listContainers returns an empty Ports array.
	// Fetch HostConfig.PortBindings via inspect to get the configured port bindings.
	const inspectResults = await Promise.all(
		rawContainers
			.filter((c) => c.State !== 'running')
			.map((c) => docker.getContainer(c.Id).inspect())
	);
	const inspectMap = new Map(inspectResults.map((info) => [info.Id, info]));

	const containers: ContainerData[] = [];

	for (const c of rawContainers) {
		const ports: Record<string, string> = {};
		if (c.Ports) {
			for (const p of c.Ports) {
				if (p.PublicPort && p.PrivatePort) {
					ports[String(p.PrivatePort)] = String(p.PublicPort);
				}
			}
		}

		// Fallback for stopped containers: read configured bindings from inspect
		if (Object.keys(ports).length === 0 && c.State !== 'running') {
			const info = inspectMap.get(c.Id);
			const bindings = (info?.HostConfig?.PortBindings ?? {}) as Record<
				string,
				Array<{ HostPort?: string }> | null
			>;
			for (const [portProto, hostBindings] of Object.entries(bindings)) {
				const containerPort = portProto.split('/')[0];
				if (!containerPort) continue;
				const hostPort = hostBindings?.[0]?.HostPort;
				ports[containerPort] = hostPort || containerPort;
			}
		}

		const rawName = c.Names?.[0] ?? c.Id;
		const image = c.Image ?? '';
		const labels = c.Labels ?? {};
		// The workspace editor companion and its helper are parts of DevHarbour, not services.
		if (labels['devharbour.editor']) continue;
		const composeProject = labels['com.docker.compose.project'] ?? undefined;
		const sandboxTag = labels[SANDBOX_TAG_LABEL];
		// Instance labels count only when they name this container's own project.
		const slotText = labels['devcontainer-dashboard.slot'];
		const composeInstanceSlot =
			composeProject &&
			labels['devcontainer-dashboard.instance'] === composeProject &&
			/^\d{1,3}$/.test(slotText ?? '')
				? Number(slotText)
				: undefined;
		const kindText = labels['devcontainer-dashboard.kind'];
		const composeKind = /^[a-z0-9][a-z0-9-]{0,63}$/.test(kindText ?? '') ? kindText : undefined;
		const presenterText = labels['devcontainer-dashboard.presenter'];
		const composePresenter = (['generic', 'web', 'database', 'profile'] as const).find(
			(item) => item === presenterText
		);

		const devcontainerConfigFile = labels['devcontainer.config_file'];
		const isDevcontainer = classifyDevcontainer(labels, image);
		// Host-network services listen directly on the host without Docker port mappings.
		const usesHostNetwork = c.HostConfig?.NetworkMode === 'host';
		if (!isDevcontainer && !usesHostNetwork && Object.keys(ports).length === 0 && !composeProject)
			continue;

		// A container in the dock follows the devcontainer app rules.
		const isPromoted = !isDevcontainer && promotions.has(dockPromotionKey(labels, rawName));
		const appRules = isDevcontainer || isPromoted;
		const localWorkspacePath = labels['devcontainer.local_folder'] ?? undefined;
		const projectName = localWorkspacePath
			? basename(localWorkspacePath)
			: cleanProjectName(rawName);

		const portBindings = publishedBindings(c.Ports, inspectMap.get(c.Id)?.HostConfig?.PortBindings);
		const serviceIdentities = Object.fromEntries(
			portBindings.flatMap(({ containerPort, protocol }) => {
				const identity =
					protocol === 'tcp' &&
					resolveServiceIdentity(
						overrides,
						labels,
						rawName,
						containerPort,
						appRules ? (explicitPolicy[containerPort] ?? 'http') : policy[containerPort]
					);
				return identity ? [[containerPort, identity]] : [];
			})
		);

		// Explicit policy blocks a port; saved/project settings otherwise precede the HTTP default.
		const serviceAppProtocols = appRules
			? Object.fromEntries(
					portBindings.flatMap(({ containerPort, protocol }) =>
						protocol !== 'tcp'
							? []
							: [
									[
										containerPort,
										explicitPolicy[containerPort] === 'off'
											? 'off'
											: (serviceIdentities[containerPort]?.protocol ??
												explicitPolicy[containerPort] ??
												'http')
									]
								]
					)
				)
			: undefined;

		// A Compose replica shares service configuration, but opens in its own dock slot.
		const replica = labels['com.docker.compose.container-number'];
		const serviceDockRefs = Object.fromEntries(
			portBindings.flatMap(({ containerPort, protocol }) => {
				if (protocol !== 'tcp') return [];
				const key = serviceOverrideKey(labels, rawName, containerPort);
				return [[containerPort, replica && /^\d+$/.test(replica) ? `${key}-${replica}` : key]];
			})
		);

		containers.push({
			id: c.Id.substring(0, 12),
			name: rawName,
			projectName,
			state: c.State ?? 'unknown',
			isDevcontainer,
			...(isPromoted ? { isPromoted } : {}),
			ports,
			portBindings,
			serviceDockRefs,
			...(serviceAppProtocols ? { serviceAppProtocols } : {}),
			...(Object.keys(serviceIdentities).length ? { serviceIdentities } : {}),
			image,
			localWorkspacePath,
			devcontainerConfigFile,
			containerWorkspaceFolder: localWorkspacePath
				? resolveContainerWorkspaceFolder(c.Mounts, localWorkspacePath)
				: undefined,
			...resolveRemoteUser(labels),
			composeProject,
			composeService: labels['com.docker.compose.service'] ?? undefined,
			composeWorkingDir: labels['com.docker.compose.project.working_dir'] || undefined,
			sandboxTag: isImageTag(sandboxTag) ? sandboxTag : undefined,
			...(composeInstanceSlot !== undefined ? { composeInstanceSlot } : {}),
			...(composeKind ? { composeKind } : {}),
			...(composePresenter ? { composePresenter } : {}),
			networks: containerNetworks(c.NetworkSettings?.Networks),
			networkPresets: resolveNetworkPresets(labels),
			hasVnc:
				ports["5904"] !== undefined ||
				ports["6904"] !== undefined ||
				portBindings?.some(
					(b) =>
						(b.containerPort === "5904" || b.containerPort === "6904") &&
						b.protocol === "tcp"
				) ||
				false
		});
	}

	return containers;
}

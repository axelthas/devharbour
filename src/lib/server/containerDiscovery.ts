import {
	readServiceOverrides,
	resolveServiceIdentity,
	serviceOverrideKey
} from './serviceIdentities';
import { resolveServicePorts } from './serviceGatewayRuntime';
import { basename } from 'node:path';
import docker from './docker';
import { resolveContainerWorkspaceFolder } from './workspaces';
import { resolveNetworkPresets, resolveRemoteUser } from './devcontainerMetadata';
import { containerNetworks } from './networkData';
import { publishedBindings } from './publishedBindings';
import { isImageTag, parseImageReference, SANDBOX_TAG_LABEL } from '$lib/imageReference';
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

/** Recognize generated image names when the container has no configuration label. */
function matchesDevcontainerImage(image: string): boolean {
	const { repository } = parseImageReference(image);
	return /^(?:vsc|jb)-.+-uid$/.test(repository.slice(repository.lastIndexOf('/') + 1));
}

/** Read devcontainers and Docker services from the daemon for initial load and polling. */
export async function listDashboardContainers(): Promise<ContainerData[]> {
	const [rawContainers, overrides] = await Promise.all([
		docker.listContainers({ all: true }),
		readServiceOverrides().catch(() => {
			console.error('[services] Cannot read service overrides');
			return {};
		})
	]);
	let policy: ReturnType<typeof resolveServicePorts> = {};
	try {
		policy = resolveServicePorts();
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
		const isDevcontainer =
			Boolean(devcontainerConfigFile?.trim()) || matchesDevcontainerImage(image);
		// Host-network services listen directly on the host without Docker port mappings.
		const usesHostNetwork = c.HostConfig?.NetworkMode === 'host';
		if (!isDevcontainer && !usesHostNetwork && Object.keys(ports).length === 0 && !composeProject)
			continue;

		const localWorkspacePath = labels['devcontainer.local_folder'] ?? undefined;
		const projectName = localWorkspacePath
			? basename(localWorkspacePath)
			: cleanProjectName(rawName);

		const portBindings = publishedBindings(c.Ports, inspectMap.get(c.Id)?.HostConfig?.PortBindings);
		const serviceIdentities = Object.fromEntries(
			portBindings.flatMap(({ containerPort, protocol }) => {
				const identity =
					protocol === 'tcp' &&
					resolveServiceIdentity(overrides, labels, rawName, containerPort, policy[containerPort]);
				return identity ? [[containerPort, identity]] : [];
			})
		);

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
			ports,
			portBindings,
			serviceDockRefs,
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
			networkPresets: resolveNetworkPresets(labels)
		});
	}

	return containers;
}

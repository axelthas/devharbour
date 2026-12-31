/**
 * Effective remote user of a devcontainer, read from its `devcontainer.metadata` label.
 * The Dev Containers CLI writes this label when it creates the container. The label lists
 * the image metadata, the Features, and devcontainer.json in that order; a later entry
 * overrides an earlier one. This is the same user that VS Code uses for the container.
 */
import type { NetworkPreset } from '$lib/types';
import {
	DEFAULT_NETWORKS,
	HOSTNAME_PATTERN,
	NETWORK_NAME_PATTERN,
	parseIPv4
} from '$lib/networkRules';

export { resolveRemoteUser, type RemoteUserFields } from './devcontainerUser.js';

/** Bounds for declared networks, so a large label cannot flood the dashboard. */
const MAX_PRESET_NETWORKS = 20;
const MAX_PRESET_SEATS = 100;

/** Return the value as a plain object, or undefined. */
function objectValue(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/** Keep one declared seat when its hostname and optional address are valid. */
function presetSeat(value: unknown): NetworkPreset['seats'] {
	const seat = objectValue(value);
	const hostname = seat?.hostname;
	const ip = seat?.ip;
	if (typeof hostname !== 'string' || !HOSTNAME_PATTERN.test(hostname)) return [];
	if (ip !== undefined && (typeof ip !== 'string' || parseIPv4(ip) === null)) return [];
	return [{ hostname, ...(ip ? { ip } : {}) }];
}

/**
 * Return the networks and seats that devcontainer.json declares under
 * `customizations["devcontainer-dashboard"].networks`, read from the metadata label.
 * A later metadata entry replaces an earlier declaration of the same network.
 * Invalid networks and seats are skipped; default networks are never declared.
 */
export function resolveNetworkPresets(labels: Record<string, string> | undefined): NetworkPreset[] {
	const raw = labels?.['devcontainer.metadata'];
	if (!raw) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	const byNetwork = new Map<string, NetworkPreset>();
	for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
		const customizations = objectValue(objectValue(entry)?.customizations);
		const networks = objectValue(customizations?.['devcontainer-dashboard'])?.networks;
		if (!Array.isArray(networks)) continue;
		for (const item of networks) {
			const fields = objectValue(item);
			if (!fields) continue;
			const network = fields.network;
			if (typeof network !== 'string' || !NETWORK_NAME_PATTERN.test(network)) continue;
			if (DEFAULT_NETWORKS.has(network)) continue;
			const seats = (Array.isArray(fields.seats) ? fields.seats : [])
				.flatMap(presetSeat)
				.slice(0, MAX_PRESET_SEATS);
			// Delete first, so the latest declaration also takes the latest position.
			byNetwork.delete(network);
			byNetwork.set(network, { network, seats });
		}
	}
	return [...byNetwork.values()].slice(-MAX_PRESET_NETWORKS);
}

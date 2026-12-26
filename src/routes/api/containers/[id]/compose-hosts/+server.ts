import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { error, json, isHttpError } from '@sveltejs/kit';
import docker from '$lib/server/docker';
import {
	composeHostsSource,
	planComposeHosts,
	restoreComposeHosts,
	reviewComposeHosts
} from '$lib/server/composeHostsPlan';
import { DEFAULT_NETWORKS, NETWORK_NAME_PATTERN } from '$lib/networkRules';
import type { RequestHandler } from './$types';

import { readHosts, supportsHosts, writeHosts } from '$lib/server/composeHostsStorage';
import { serializeNetworkWrite } from '$lib/server/networkWrites';

const idPattern = /^[0-9a-f]{12,64}$/;
const composeProject = 'com.docker.compose.project';
const composeService = 'com.docker.compose.service';

/** Refuse host/custom mounts and non-devcontainers before allowing writes. */
async function destination(id: string) {
	if (!idPattern.test(id)) error(400, 'Invalid devcontainer ID.');
	const info = await docker.getContainer(id).inspect();
	if (!info.State.Running || !info.Config.Labels?.['devcontainer.local_folder'])
		error(409, 'Choose a running devcontainer.');
	if (!supportsHosts(info))
		error(409, 'This devcontainer does not have a supported Docker-managed hosts file.');
	return info;
}

/** List running Compose donors on user-defined networks already shared with the target. */
async function donors(
	target: Awaited<ReturnType<typeof destination>>,
	prospectiveNetwork?: string
) {
	const networks = Object.values(target.NetworkSettings.Networks).map(
		(network) => network.NetworkID
	);
	return (
		await docker.listContainers({
			filters: { status: ['running'], label: [composeProject, composeService] }
		})
	).flatMap((candidate) => {
		if (candidate.Id === target.Id) return [];
		return Object.entries(candidate.NetworkSettings.Networks).flatMap(([network, endpoint]) =>
			(prospectiveNetwork
				? network === prospectiveNetwork
				: networks.includes(endpoint.NetworkID)) && !DEFAULT_NETWORKS.has(network)
				? [
						{
							id: candidate.Id,
							network,
							networkId: endpoint.NetworkID,
							project: candidate.Labels[composeProject],
							service: candidate.Labels[composeService],
							name: candidate.Names[0]?.replace(/^\//, '') ?? candidate.Id.slice(0, 12)
						}
					]
				: []
		);
	});
}

/** Build an address warning from observed Docker IPAM, not from application-specific names. */
async function addressCheck(networkId: string) {
	const selected = new BlockList();
	const other = new BlockList();
	for (const network of await docker.listNetworks()) {
		for (const config of network.IPAM?.Config ?? []) {
			const [ip, prefix] = (config.Subnet ?? '').split('/');
			const family = isIP(ip);
			const bits = Number(prefix);
			if (family && /^\d+$/.test(prefix ?? '') && bits >= 0 && bits <= (family === 6 ? 128 : 32))
				(network.Id === networkId ? selected : other).addSubnet(
					ip,
					bits,
					family === 6 ? 'ipv6' : 'ipv4'
				);
		}
	}
	return (ip: string) => {
		const family = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
		return !selected.check(ip, family) && other.check(ip, family);
	};
}

export const GET: RequestHandler = async ({ params, url }) => {
	try {
		const target = await destination(params.id);
		const prospectiveNetwork = url.searchParams.get('network');
		if (prospectiveNetwork !== null) {
			if (
				!NETWORK_NAME_PATTERN.test(prospectiveNetwork) ||
				DEFAULT_NETWORKS.has(prospectiveNetwork)
			)
				error(400, 'Choose an existing user-defined network.');
			return json({ sources: await donors(target, prospectiveNetwork) });
		}
		const [sources, current] = await Promise.all([donors(target), readHosts(target.Id)]);
		const active = restoreComposeHosts(current).active;
		const importSource = composeHostsSource(current);
		const activeNetwork = Object.entries(target.NetworkSettings.Networks).find(
			([, entry]) => entry.NetworkID === importSource?.networkId
		)?.[0];
		return json({ sources, active, activeNetwork, importSource });
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		throw error(503, 'Could not inspect hosts import for this devcontainer.');
	}
};

export const POST: RequestHandler = async ({ params, request }) => {
	const body = await request.json().catch(() => null);
	if (!body || !['preview', 'apply', 'remove'].includes(body.action))
		error(400, 'Invalid hosts action.');
	const run = async () => {
		const target = await destination(params.id);
		const current = await readHosts(target.Id);
		let next: string;
		if (body.action === 'remove') {
			next = restoreComposeHosts(current).text;
		} else {
			const donor = (await donors(target)).find(
				(item) => item.id === body.source && item.networkId === body.network
			);
			if (!donor) error(409, 'Choose a running Compose source on an attached network.');
			const info = await docker.getContainer(donor.id).inspect();
			if (
				!info.State.Running ||
				info.NetworkSettings.Networks[donor.network]?.NetworkID !== donor.networkId
			)
				error(409, 'The source is no longer on the selected network.');
			const [source, foreignAddress] = await Promise.all([
				readHosts(info.Id),
				addressCheck(donor.networkId)
			]);
			const identityNames = [info, target].flatMap((container) => [
				container.Config.Hostname,
				...(container.Config.Domainname
					? [`${container.Config.Hostname}.${container.Config.Domainname}`]
					: []),
				container.Name.replace(/^\//, ''),
				container.Id,
				container.Id.slice(0, 12)
			]);
			const { text, skipped, additions, unchanged, changes } = planComposeHosts({
				target: current,
				donor: source,
				identityNames,
				foreignAddress,
				source: { networkId: donor.networkId, sourceId: donor.id }
			});
			const review = {
				...reviewComposeHosts(
					current,
					additions.length || unchanged.length || changes.length ? text : current,
					[...unchanged, ...additions, ...changes].map(({ name }) => name)
				),
				skipped
			};
			const revision = createHash('sha256')
				.update(
					JSON.stringify([target.Id, donor.id, donor.networkId, current, source, text, review])
				)
				.digest('hex');
			if (body.action === 'preview') return json({ ...review, revision });
			if (body.revision !== revision)
				error(409, 'The source or devcontainer changed. Check the source again.');
			if (review.noWrite) return json({ active: restoreComposeHosts(current).active });
			if (review.changes.length && body.replace !== true)
				error(409, 'Approve the listed replacements first.');
			next = text;
		}
		await writeHosts(target.Id, current, next);
		return json({ active: restoreComposeHosts(next).active });
	};
	try {
		if (body.action === 'preview') return await run();
		return await serializeNetworkWrite(run);
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		throw error(
			503,
			'Could not complete the hosts operation. Inspect the current state before retrying.'
		);
	}
};

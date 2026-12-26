import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { PassThrough } from 'node:stream';
import { error, json, isHttpError } from '@sveltejs/kit';
import docker from '$lib/server/docker';
import { planComposeHosts, restoreComposeHosts } from '$lib/server/composeHostsPlan';
import { DEFAULT_NETWORKS } from '$lib/networkRules';
import type { RequestHandler } from './$types';

const idPattern = /^[0-9a-f]{12,64}$/;
const limit = 48 * 1024;
const composeProject = 'com.docker.compose.project';
const composeService = 'com.docker.compose.service';
let writes: Promise<unknown> = Promise.resolve();

/** Run a fixed command with literal arguments. Never interpolate hosts content into shell code. */
async function exec(id: string, command: string[], user?: string) {
	const job = await docker.getContainer(id).exec({
		Cmd: command,
		...(user ? { User: user } : {}),
		AttachStdout: true,
		AttachStderr: true
	});
	const stream = await job.start({ hijack: true, stdin: false });
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const chunks: Buffer[] = [];
	let size = 0;
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => stream.destroy(new Error('Hosts operation timed out')), 6000);
		const finish = () => {
			clearTimeout(timer);
			resolve();
		};
		stdout.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > limit) stream.destroy(new Error('Hosts file exceeds the size limit'));
			else chunks.push(chunk);
		});
		stderr.resume();
		stream.once('error', (cause) => {
			clearTimeout(timer);
			reject(cause);
		});
		stream.once('end', finish);
		stream.once('close', finish);
		docker.modem.demuxStream(stream, stdout, stderr);
	});
	const { ExitCode } = await job.inspect();
	if (ExitCode === 41) error(409, 'The devcontainer hosts file changed. Preview it again.');
	if (ExitCode !== 0 || size > limit)
		error(409, 'Could not safely read or update the container hosts file.');
	const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
	if (text.includes('\0')) error(409, 'The hosts file is not supported text.');
	return text;
}

const readHosts = (id: string) => exec(id, ['head', '-c', String(limit + 1), '/etc/hosts']);

/** Refuse host/custom mounts and non-devcontainers before allowing writes. */
async function destination(id: string) {
	if (!idPattern.test(id)) error(400, 'Invalid devcontainer ID.');
	const info = await docker.getContainer(id).inspect();
	if (!info.State.Running || !info.Config.Labels?.['devcontainer.local_folder'])
		error(409, 'Choose a running devcontainer.');
	const mode = info.HostConfig.NetworkMode;
	if (
		mode === 'host' ||
		mode === 'none' ||
		mode?.startsWith('container:') ||
		info.Mounts.some(({ Destination }) =>
			['/', '/etc', '/etc/hosts'].includes(Destination.replace(/\/$/, '') || '/')
		)
	)
		error(409, 'This devcontainer does not have a supported Docker-managed hosts file.');
	return info;
}

/** List running Compose donors on user-defined networks already shared with the target. */
async function donors(target: Awaited<ReturnType<typeof destination>>) {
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
			networks.includes(endpoint.NetworkID) && !DEFAULT_NETWORKS.has(network)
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

export const GET: RequestHandler = async ({ params }) => {
	try {
		const target = await destination(params.id);
		const [sources, current] = await Promise.all([donors(target), readHosts(target.Id)]);
		return json({ sources, active: restoreComposeHosts(current).active });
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
			const { text, ...review } = planComposeHosts({
				target: current,
				donor: source,
				identityNames,
				foreignAddress
			});
			const revision = createHash('sha256')
				.update(
					JSON.stringify([target.Id, donor.id, donor.networkId, current, source, text, review])
				)
				.digest('hex');
			if (body.action === 'preview') return json({ ...review, revision });
			if (!review.mappings.length) error(409, 'The source has no eligible host mappings.');
			if (body.revision !== revision)
				error(409, 'The source or devcontainer changed. Preview it again.');
			if (review.conflicts.length && body.replace !== true)
				error(409, 'Approve the listed replacements first.');
			next = text;
		}
		if (Buffer.byteLength(next) > limit)
			error(409, 'The resulting hosts file exceeds the size limit.');
		if (next !== current) {
			// Docker bind-mounts this file. Rename cannot replace it. Compare before writing in place.
			await exec(
				target.Id,
				[
					'sh',
					'-c',
					'set -e; test -f /etc/hosts && test ! -L /etc/hosts || exit 1; [ "$(cat /etc/hosts && printf .)" = "$1." ] || exit 41; printf %s "$2" > /etc/hosts || { printf %s "$1" > /etc/hosts; exit 1; }',
					'compose-hosts',
					current,
					next
				],
				'0'
			);
			if ((await readHosts(target.Id)) !== next)
				error(409, 'The hosts file changed during verification. Review it before retrying.');
		}
		return json({ active: body.action !== 'remove' });
	};
	try {
		if (body.action === 'preview') return await run();
		const next = writes.then(run, run);
		writes = next.catch(() => undefined);
		return await next;
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		throw error(
			503,
			'Could not complete the hosts operation. Inspect the current state before retrying.'
		);
	}
};

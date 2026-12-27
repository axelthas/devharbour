import { PassThrough } from 'node:stream';
import type { ContainerInspectInfo } from 'dockerode';
import { error } from '@sveltejs/kit';
import docker from '$lib/server/docker';
import { composeHostsSource, restoreComposeHosts } from './composeHostsPlan';

const limit = 48 * 1024;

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

export const readHosts = (id: string) => exec(id, ['head', '-c', String(limit + 1), '/etc/hosts']);

/** Identify the Docker-managed hosts files that this feature can write. */
export function supportsHosts(info: ContainerInspectInfo) {
	const mode = info.HostConfig.NetworkMode;
	return (
		mode !== 'host' &&
		mode !== 'none' &&
		!mode?.startsWith('container:') &&
		!info.Mounts.some(({ Destination }) =>
			['/', '/etc', '/etc/hosts'].includes(Destination.replace(/\/$/, '') || '/')
		)
	);
}

/** Compare the current file before writing, then verify the result. */
export async function writeHosts(id: string, current: string, next: string) {
	if (Buffer.byteLength(next) > limit)
		error(409, 'The resulting hosts file exceeds the size limit.');
	if (next !== current) {
		// Docker bind-mounts this file. Rename cannot replace it. Compare before writing in place.
		await exec(
			id,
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
		if ((await readHosts(id)) !== next)
			error(409, 'The hosts file changed during verification. Review it before retrying.');
	}
}

/** Restore only imports on the network being detached, before Docker rewires the file. */
export async function restoreHostsBeforeDisconnect(info: ContainerInspectInfo, network: string) {
	if (!info.State.Running || !supportsHosts(info)) return false;
	const networkId = info.NetworkSettings.Networks[network]?.NetworkID;
	if (!networkId) return false;
	const current = await readHosts(info.Id);
	const source = composeHostsSource(current);
	if (source?.networkId !== networkId) return false;
	const restored = restoreComposeHosts(current);
	await writeHosts(info.Id, current, restored.text);
	return restored.active;
}

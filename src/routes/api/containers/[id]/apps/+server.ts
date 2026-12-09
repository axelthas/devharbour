/** Probe a running devcontainer for its OpenCode executable without installing anything. */
import { error, json } from '@sveltejs/kit';
import docker from '$lib/server/docker';
import { isDevcontainer } from '$lib/devcontainerIdentity';
import { resolveRemoteUser } from '$lib/server/devcontainerMetadata';
import type { RequestHandler } from './$types';

const cache = new Map<string, { expires: number; probe: Promise<boolean> }>();

/** Run a fixed command as the devcontainer user. Do not accept a browser-supplied command. */
async function hasOpenCode(id: string, user?: string): Promise<boolean> {
	const exec = await docker.getContainer(id).exec({
		Cmd: ['sh', '-lc', 'command -v opencode >/dev/null 2>&1'],
		...(user ? { User: user } : {}),
		AttachStdout: true,
		AttachStderr: true
	});
	const stream = await exec.start({ hijack: true, stdin: false });
	const ended = await new Promise<boolean>((resolve) => {
		let finished = false;
		const finish = (success: boolean) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			resolve(success);
		};
		const timer = setTimeout(() => {
			stream.destroy();
			finish(false);
		}, 3000);
		stream.once('end', () => finish(true));
		stream.once('close', () => finish(true));
		stream.once('error', () => finish(false));
		stream.resume();
	});
	return ended && (await exec.inspect()).ExitCode === 0;
}

export const GET: RequestHandler = async ({ params }) => {
	const id = params.id;
	if (!/^[a-f0-9]{12,64}$/.test(id)) error(400, 'Invalid container ID.');
	const info = await docker
		.getContainer(id)
		.inspect()
		.catch(() => error(404, 'Container not found.'));
	if (!info.Id.startsWith(id) || !isDevcontainer(info.Config?.Labels ?? {}, info.Config?.Image))
		error(404, 'Devcontainer not found.');
	if (!info.State?.Running) error(409, 'Container is not running.');
	const remote = resolveRemoteUser(info.Config?.Labels ?? {});
	if (remote.remoteUserError)
		return json(
			{ opencode: false, reason: remote.remoteUserError },
			{ headers: { 'cache-control': 'no-store' } }
		);
	const key = `${info.Id}:${info.State.StartedAt}:${remote.remoteUser ?? ''}`;
	const now = Date.now();
	let item = cache.get(key);
	if (!item || item.expires <= now) {
		if (cache.size >= 500)
			for (const [entry, value] of cache) if (value.expires <= now) cache.delete(entry);
		if (cache.size >= 500) cache.delete(cache.keys().next().value!);
		item = {
			expires: now + 60_000,
			probe: hasOpenCode(info.Id, remote.remoteUser).catch(() => false)
		};
		cache.set(key, item);
	}
	return json({ opencode: await item.probe }, { headers: { 'cache-control': 'no-store' } });
};

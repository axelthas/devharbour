/** Read one declared choice without writing files or starting a Compose action. */
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import docker from '$lib/server/docker';
import { InstanceRequestError } from '$lib/server/composeInstanceService';
import { observeChoice } from '$lib/server/composeObservation';
import { ComposeTargetError, resolveComposeTarget } from '$lib/server/composeSandbox';

const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT ?? '/workspaces';

export const GET: RequestHandler = async ({ url, request }) => {
	const params = url.searchParams;
	try {
		const target = await resolveComposeTarget(WORKSPACE_ROOT, {
			repoPath: params.get('repoPath'),
			files: params.getAll('file'),
			profiles: params.getAll('profile'),
			envFile: params.get('envFile') ?? undefined,
			tag: params.get('tag') ?? undefined
		});
		const observation = await observeChoice({
			workspaceRoot: WORKSPACE_ROOT,
			target,
			project: params.get('project'),
			instance: params.get('instance'),
			action: params.get('action'),
			listContainers: (options) => docker.listContainers(options),
			signal: request.signal
		});
		return json(observation, { headers: { 'cache-control': 'no-store' } });
	} catch (cause) {
		if (cause instanceof InstanceRequestError) throw error(cause.status, cause.message);
		if (cause instanceof ComposeTargetError) throw error(400, 'Invalid Compose selection');
		throw error(503, 'Could not observe the current choice');
	}
};

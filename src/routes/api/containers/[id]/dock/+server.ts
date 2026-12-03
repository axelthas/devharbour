/** Add a Docker container to the dock, or remove it. Devcontainers are always in the dock. */
import { error, json } from '@sveltejs/kit';
import docker from '$lib/server/docker';
import { isDevcontainer } from '$lib/devcontainerIdentity';
import { dockPromotionKey, saveDockPromotion } from '$lib/server/dockPromotions';
import type { RequestHandler } from './$types';

/** Read `{ promoted: boolean }` from the request body. */
async function promotedFrom(request: Request): Promise<boolean> {
	const body = (await request.json().catch(() => null)) as { promoted?: unknown } | null;
	if (typeof body?.promoted !== 'boolean') throw error(400, 'Send { "promoted": true | false }');
	return body.promoted;
}

export const PUT: RequestHandler = async ({ params, request }) => {
	if (!/^[a-f0-9]{12,64}$/.test(params.id)) throw error(400, 'Invalid container id');
	const promoted = await promotedFrom(request);
	let info;
	try {
		info = await docker.getContainer(params.id).inspect();
	} catch {
		throw error(404, 'Container is missing or cannot be inspected. Refresh the dashboard.');
	}
	const labels = info.Config?.Labels ?? {};
	if (isDevcontainer(labels, info.Config?.Image))
		throw error(400, 'A devcontainer is always in the dock while it runs');
	try {
		await saveDockPromotion(dockPromotionKey(labels, info.Name), promoted);
	} catch (cause) {
		console.error('[dock] Cannot save dock promotion', cause);
		throw error(500, 'Cannot save the dock setting');
	}
	return json({ promoted });
};

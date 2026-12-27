import { artifactLaunchManifest } from '$lib/artifactLaunch';
import { findWebApp } from '$lib/server/artifacts/webapps';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Serve only installed app identity, behind the normal dashboard authentication gate. */
export const GET: RequestHandler = async ({ params }) => {
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(404, 'Web app not found.');
	const app = await findWebApp(params.id);
	if (!app) error(404, 'Web app not found.');
	return new Response(JSON.stringify(artifactLaunchManifest(app.id, app.name)), {
		headers: {
			'content-type': 'application/manifest+json',
			'cache-control': 'private, no-store',
			'x-content-type-options': 'nosniff'
		}
	});
};

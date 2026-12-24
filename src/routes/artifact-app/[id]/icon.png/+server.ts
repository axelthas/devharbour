import { fallbackAppIcon } from '$lib/server/artifacts/appIcon';
import { findWebApp, selectedWebAppIcon } from '$lib/server/artifacts/webapps';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Serve one app's PNG through the normal dashboard authentication gate. */
export const GET: RequestHandler = async ({ params }) => {
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(404, 'Web app not found.');
	const app = await findWebApp(params.id);
	if (!app) error(404, 'Web app not found.');
	const icon = (await selectedWebAppIcon(app.id, app.commit)) ?? fallbackAppIcon(app.id, app.name);
	return new Response(new Uint8Array(icon), {
		headers: {
			'content-type': 'image/png',
			'cache-control': 'private, no-store',
			'x-content-type-options': 'nosniff'
		}
	});
};

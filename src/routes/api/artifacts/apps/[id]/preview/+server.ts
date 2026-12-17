import { error } from '@sveltejs/kit';
import { webAppPreview } from '$lib/server/artifacts/webapps';
import type { RequestHandler } from './$types';

/** Serve a passive image from the installed commit, without running the app. */
export const GET: RequestHandler = async ({ params }) => {
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(404, 'App not found.');
	const image = await webAppPreview(params.id).catch(() => undefined);
	if (!image) error(404, 'Preview not found.');
	return new Response(new Uint8Array(image), {
		headers: {
			'content-type': 'image/png',
			'cache-control': 'private, no-store',
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'; sandbox"
		}
	});
};

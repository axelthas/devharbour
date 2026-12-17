import { error } from '@sveltejs/kit';
import { pageLibrary } from '$lib/server/artifacts/pages';
import type { RequestHandler } from './$types';

/** Serve a passive Page preview, never execute Page HTML in a library card. */
export const GET: RequestHandler = async ({ params }) => {
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(404, 'Page not found.');
	const image = await pageLibrary.previewImage(params.id).catch(() => undefined);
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

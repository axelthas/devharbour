import { error } from '@sveltejs/kit';
import { marketplace } from '$lib/server/artifacts/marketplace';
import type { RequestHandler } from './$types';

/** Serve only a listed project's image at its selected commit. */
export const GET: RequestHandler = async ({ params }) => {
	const id = Number(params.project);
	if (!Number.isSafeInteger(id) || id < 1 || String(id) !== params.project)
		error(404, 'Project not found.');
	const image = await marketplace.preview(id).catch(() => undefined);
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

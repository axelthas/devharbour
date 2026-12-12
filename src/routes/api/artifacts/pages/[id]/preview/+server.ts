import { error, json } from '@sveltejs/kit';
import { pageLibrary } from '$lib/server/artifacts/pages';
import type { RequestHandler } from './$types';

const ID = /^[a-f0-9]{64}$/;

/** Return the latest Page HTML for a sandboxed library thumbnail. */
export const GET: RequestHandler = async ({ params, setHeaders }) => {
	if (!ID.test(params.id)) error(404, 'Page not found.');
	const preview = await pageLibrary.preview(params.id);
	if (!preview) error(404, 'Page not found.');
	setHeaders({ 'cache-control': 'no-store' });
	return json({ html: preview.html });
};

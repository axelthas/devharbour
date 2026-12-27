import { error } from '@sveltejs/kit';
import { ARTIFACT_CSP } from '$lib/agentArtifactPreview';
import { pageLibrary } from '$lib/server/artifacts/pages';
import type { RequestHandler } from './$types';

/** Open the Page with an opaque sandbox and no network access, in the viewer or a separate tab. */
export const GET: RequestHandler = async ({ params }) => {
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(404, 'Page not found.');
	const preview = await pageLibrary.preview(params.id);
	if (!preview) error(404, 'Page not found.');
	return new Response(preview.html, {
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			'content-security-policy': `${ARTIFACT_CSP}; sandbox allow-scripts; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
			'x-content-type-options': 'nosniff',
			'x-frame-options': 'SAMEORIGIN',
			'referrer-policy': 'no-referrer'
		}
	});
};

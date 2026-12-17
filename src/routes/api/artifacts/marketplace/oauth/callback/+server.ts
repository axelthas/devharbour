import { marketplace } from '$lib/server/artifacts/marketplace';
import type { RequestHandler } from './$types';

const RETURN = '/apps/devharbour/artifacts?view=marketplace&rescan=1&gitlab=';

/**
 * Finish a GitLab sign-in. This route is public because the session cookie is SameSite=Strict
 * and the browser does not send it on the redirect from GitLab. Only a single-use state that
 * this process issued to a signed-in owner is accepted. The page then navigates to the
 * marketplace from this origin, so that navigation carries the session cookie again.
 */
export const GET: RequestHandler = async ({ url }) => {
	const read = (name: string) => (url.searchParams.get(name) ?? '').slice(0, 2048);
	const outcome = await marketplace.completeOAuth({
		state: read('state'),
		code: read('code'),
		error: read('error')
	});
	const target = `${RETURN}${outcome}`.replaceAll('&', '&amp;');
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${target}"><title>DevHarbour</title></head><body><p>Returning to DevHarbour. <a href="${target}">Continue</a></p></body></html>`;
	return new Response(html, {
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			// The callback URL holds the authorization code. Do not send it as a referrer.
			'referrer-policy': 'no-referrer',
			'content-security-policy': "default-src 'none'"
		}
	});
};

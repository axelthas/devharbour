/** Receive the cross-site redirect without exchanging a code or modifying Settings. */
import type { RequestHandler } from './$types';

/** A same-site Continue navigation restores the dashboard's strict session cookie. */
export const GET: RequestHandler = ({ url }) => {
	const { searchParams } = url;
	const code = searchParams.get('code');
	const state = searchParams.get('state');
	const valid =
		!searchParams.has('error') &&
		searchParams.getAll('code').length === 1 &&
		searchParams.getAll('state').length === 1 &&
		code &&
		code.length <= 4096 &&
		state &&
		/^[A-Za-z0-9_-]{43}$/.test(state);
	const fragment = valid
		? new URLSearchParams({ gatewayOAuth: '1', code, state })
		: new URLSearchParams({ gatewayOAuth: 'error' });
	const location = `/settings?section=mcp-gateway#${fragment.toString().replaceAll('&', '&amp;')}`;
	return new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><title>DevHarbour MCP sign-in</title><main><h1>DevHarbour MCP sign-in</h1><p>${valid ? 'Return to DevHarbour to finish connecting the server.' : 'The provider did not complete sign-in.'}</p><a href="${location}">Continue to DevHarbour</a></main></html>`,
		{
			headers: {
				'Content-Type': 'text/html; charset=utf-8',
				'Cache-Control': 'no-store',
				'Referrer-Policy': 'no-referrer',
				'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
			}
		}
	);
};

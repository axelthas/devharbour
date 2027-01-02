import { AUTH_COOKIE_NAME, assertAuthConfigured, isSessionValid } from '$lib/server/auth';
import { browserAuthTokens } from '$lib/server/brain/browser';
import { sameOrigin } from '$lib/server/requestPolicy';
import type { Handle } from '@sveltejs/kit/hooks';
import { MARKETPLACE_OAUTH_CALLBACK_PATH } from '$lib/artifactMarketplace';
import { registerAutograntHandlers } from '$lib/server/brain/autogrant';
import { AUTOGRANT_SETTING, autograntEnabled } from '$lib/server/brain/autograntConfig';
import { openBrowserGrant } from '$lib/server/brain/browserGrant';
import { inspectBrainTarget } from '$lib/server/brain/targets';

// Autogrant opens grants from the MCP listener with the same inspection as a manual grant.
registerAutograntHandlers({
	inspect: async (id) => (await inspectBrainTarget(id)).target,
	openBrowser: (minutes) =>
		openBrowserGrant({ minutes, allowInput: true, startPath: '/', automatic: true })
});

/** Find a key anywhere in a parsed JSON body. */
function findSetting(value: unknown, key: string): unknown {
	if (!value || typeof value !== 'object') return undefined;
	if (key in value) return (value as Record<string, unknown>)[key];
	for (const child of Object.values(value)) {
		const found = findSetting(child, key);
		if (found !== undefined) return found;
	}
	return undefined;
}

/**
 * True when a Settings request from the Brain browser would turn Autogrant on, through the
 * setting or through the environment. Only the operator turns Autogrant on.
 */
async function enablesAutogrant(request: Request): Promise<boolean> {
	const body = await request
		.clone()
		.json()
		.catch(() => undefined);
	if (JSON.stringify(body ?? null).includes('BRAIN_AUTOGRANT')) return true;
	return findSetting(body, AUTOGRANT_SETTING) === true && !autograntEnabled();
}
// The GitLab OAuth callback checks its own single-use state; see its route for the reason.
const PUBLIC_PATHS = new Set(['/login', '/setup', '/robots.txt', MARKETPLACE_OAUTH_CALLBACK_PATH]);

/** Prevent an embedded service from navigating its frame into the operator UI. */
function protectDocument(response: Response, route: string | null): Response {
	// These endpoints own their frame policy and never render the operator UI.
	if (
		route === '/api/services/dock/[serviceRef]/[port]' ||
		route === '/api/editor/[id]/frame' ||
		route === '/api/artifacts/[id]/frame' ||
		route === '/api/artifacts/pages/[id]/open'
	)
		return response;
	if (!response.headers.get('content-type')?.startsWith('text/html')) return response;
	const headers = new Headers(response.headers);
	headers.append('content-security-policy', "frame-ancestors 'none'");
	headers.set('x-frame-options', 'DENY');
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

/** Enforce browser-origin writes before authentication in HTTP and Tailscale deployments. */
export const handle: Handle = async ({ event, resolve }) => {
	assertAuthConfigured();
	const expected = process.env.ORIGIN || event.url.origin;
	const origin = event.request.headers.get('origin');
	const write = !['GET', 'HEAD', 'OPTIONS'].includes(event.request.method);
	if (write && !sameOrigin(origin, expected))
		return new Response('Dashboard origin required', { status: 403 });
	if (process.env.TAILSCALE_SOCKET || process.env.LOCAL_SERVICE_DOCK === '1') {
		const site = event.request.headers.get('sec-fetch-site');
		const navigation = event.request.headers.get('sec-fetch-mode') === 'navigate';
		if (
			event.request.headers.has('service-worker') ||
			(origin && !sameOrigin(origin, expected)) ||
			(!origin && site && !['same-origin', 'none'].includes(site) && !navigation)
		)
			return new Response('Dashboard origin required', { status: 403 });
	}
	// The app launcher signs in inside its own scope and gates its data and start action.
	if (
		PUBLIC_PATHS.has(event.url.pathname) ||
		event.route.id === '/api/settings/mcp-gateway/oauth/callback' ||
		event.route.id === '/artifact-app/[id]' ||
		event.url.pathname.startsWith('/_app/')
	)
		return protectDocument(await resolve(event), event.route.id);
	const session = event.cookies.get(AUTH_COOKIE_NAME);
	// A Brain browser acts as the operator but must not change Brain access or watch itself.
	if (
		session &&
		browserAuthTokens.has(session) &&
		(event.url.pathname.startsWith('/api/brain/') ||
			event.url.pathname.startsWith('/api/settings/mcp-gateway'))
	)
		return new Response(
			JSON.stringify({ message: 'The Brain browser cannot manage Brain access.' }),
			{
				status: 403,
				headers: { 'Content-Type': 'application/json' }
			}
		);
	if (
		session &&
		browserAuthTokens.has(session) &&
		event.url.pathname === '/api/settings' &&
		event.request.method === 'POST' &&
		(await enablesAutogrant(event.request))
	)
		return new Response(
			JSON.stringify({ message: 'The Brain browser cannot turn on Autogrant.' }),
			{ status: 403, headers: { 'Content-Type': 'application/json' } }
		);
	if (isSessionValid(session)) return protectDocument(await resolve(event), event.route.id);
	if (event.url.pathname.startsWith('/api/'))
		return new Response(JSON.stringify({ message: 'Authentication required' }), {
			status: 401,
			headers: { 'Content-Type': 'application/json' }
		});
	return new Response(null, {
		status: 303,
		headers: {
			Location: `/login?${new URLSearchParams({ next: `${event.url.pathname}${event.url.search}` })}`
		}
	});
};

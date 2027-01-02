/** Authenticated browser operations for upstream OAuth. */
import { json } from '@sveltejs/kit';
import { AUTH_COOKIE_NAME } from '$lib/server/auth';
import { gatewayOAuth, isGatewayEditError } from '$lib/server/brain/upstreamConfig';
import { settingsBody, SettingsError } from '$lib/server/settings';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

/** Begin sign-in or finish a callback under the original operator session. */
export const POST: RequestHandler = async ({ request, url, cookies }) => {
	const session = cookies.get(AUTH_COOKIE_NAME);
	if (!session) return json({ message: 'Sign in to DevHarbour first.' }, { status: 401, headers });
	try {
		const body = await settingsBody(request);
		return json(await gatewayOAuth(body, url.origin, session), { headers });
	} catch (error) {
		const known = isGatewayEditError(error) || error instanceof SettingsError;
		return json(
			{
				message: known
					? error.message
					: 'OAuth sign-in failed. Check the issuer, client registration, or sign in again.'
			},
			{ status: known ? error.status : 422, headers }
		);
	}
};

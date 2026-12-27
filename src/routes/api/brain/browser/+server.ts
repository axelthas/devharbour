import { error, json } from '@sveltejs/kit';
import {
	BRAIN_GRANT_MINUTES,
	type BrainExposure,
	type BrainGrantMinutes,
	BRAIN_BROWSER_DEFAULT_SIZE,
	brainBrowserSize
} from '$lib/brainTypes';
import { AUTH_COOKIE_NAME, createSession, revokeSession } from '$lib/server/auth';
import { createGrant, grantView, pruneExpiredGrants } from '$lib/server/brain/access';
import {
	bindBrowserSession,
	browserAuthTokens,
	BROWSER_TARGET_ID,
	BROWSER_TARGET_NAME,
	browserOrigin,
	discardBrowserSession,
	openBrowserSession,
	type BrowserSession
} from '$lib/server/brain/browser';
import { brainHttpError } from '$lib/server/brain/http';
import { brainState } from '$lib/server/brain/state';
import { DisplayInputError } from '$lib/server/displayInput';
import { ScreenshotError } from '$lib/server/vncScreenshot';
import type { RequestHandler } from './$types';

/** What the operator accepts with a browser grant; input adds a danger that needs acceptance. */
function browserExposure(origin: URL, allowInput: boolean): BrainExposure[] {
	return [
		{
			level: 'info',
			message: `Brain sees ${origin.host} in a separate headless browser. It never receives your password or the session cookie.`
		},
		{
			level: 'info',
			message:
				'The browser loads only DevHarbour and the DevHarbour services next to it. Other sites are blocked.'
		},
		{
			level: 'warning',
			message:
				'Screenshots and recordings show everything on the page, including secrets that DevHarbour displays.'
		},
		...(allowInput
			? [
					{
						level: 'danger' as const,
						message:
							'Clicks and typing act as you: Brain can use every DevHarbour control, including terminals, container actions and Settings.'
					}
				]
			: [])
	];
}

/**
 * Open a DevHarbour browser for Brain. The server creates a separate dashboard session for the
 * browser, so the operator signs in by approving the grant and no credential reaches Brain.
 * The grant ends the browser, and the browser ends the grant.
 */
export const POST: RequestHandler = async ({ request }) => {
	if (!brainState.gateway) throw error(409, 'The Brain MCP endpoint is not enabled.');
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}
	const fields = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
	const { minutes, allowInput, startPath, acceptRisks } = fields;
	const size =
		fields.size === undefined ? BRAIN_BROWSER_DEFAULT_SIZE : brainBrowserSize(fields.size);
	if (!size) throw error(400, 'size must be 1440 x 900, 1920 x 1080 or 2560 x 1440.');
	if (
		typeof allowInput !== 'boolean' ||
		typeof startPath !== 'string' ||
		typeof acceptRisks !== 'boolean' ||
		!BRAIN_GRANT_MINUTES.includes(minutes as BrainGrantMinutes)
	)
		throw error(400, 'Send minutes, allowInput, startPath and acceptRisks');
	if (allowInput && !acceptRisks)
		throw error(400, 'Accept that browser input acts as you to allow clicks and typing.');
	pruneExpiredGrants();
	if ([...brainState.grants.values()].some((grant) => grant.kind === 'browser'))
		throw error(409, 'Brain already has a DevHarbour browser. Revoke it first.');
	const token = createSession();
	browserAuthTokens.add(token);
	const endAuth = () => {
		browserAuthTokens.delete(token);
		revokeSession(token);
	};
	let session: BrowserSession;
	try {
		session = await openBrowserSession({
			startPath,
			viewport: { width: size.width, height: size.height },
			cookie: { name: AUTH_COOKIE_NAME, value: token },
			revokeAuth: endAuth
		});
	} catch (cause) {
		endAuth();
		if (cause instanceof DisplayInputError) throw error(400, cause.message);
		if (cause instanceof ScreenshotError) throw error(cause.status, cause.message);
		brainHttpError(cause);
	}
	try {
		const grant = createGrant(
			{
				containerId: BROWSER_TARGET_ID,
				containerName: BROWSER_TARGET_NAME,
				kind: 'browser',
				startedAt: new Date(session.startedAt).toISOString(),
				user: 'your dashboard session',
				userSource: 'a sign-in created for this grant',
				exposure: browserExposure(browserOrigin(), allowInput),
				allowScreenshot: true,
				allowInput
			},
			minutes as BrainGrantMinutes
		);
		bindBrowserSession(session, grant.id);
		return json(grantView(grant), { status: 201 });
	} catch (cause) {
		await discardBrowserSession(session);
		brainHttpError(cause);
	}
};

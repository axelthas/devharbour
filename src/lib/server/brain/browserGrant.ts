/**
 * Open a DevHarbour browser grant. The operator route and Autogrant both use this function:
 * the server creates a separate dashboard session for the browser, so no credential reaches
 * Brain. The grant ends the browser, and the browser ends the grant.
 */
import {
	type BrainBrowserSize,
	type BrainExposure,
	type BrainGrantMinutes,
	BRAIN_BROWSER_DEFAULT_SIZE
} from '$lib/brainTypes';
import { AUTH_COOKIE_NAME, createSession, revokeSession } from '$lib/server/auth';
import { BrainAccessError, createGrant, pruneExpiredGrants } from '$lib/server/brain/access';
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
import { brainState, type BrainGrant } from '$lib/server/brain/state';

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

export interface BrowserGrantOptions {
	minutes: BrainGrantMinutes;
	allowInput: boolean;
	startPath: string;
	size?: BrainBrowserSize;
	/** True when an AI agent opens the browser with Autogrant */
	automatic?: boolean;
}

/** Open the browser and its grant. Failures keep their original error type. */
export async function openBrowserGrant(options: BrowserGrantOptions): Promise<BrainGrant> {
	if (!brainState.gateway)
		throw new BrainAccessError('The Brain MCP endpoint is not enabled.', 409);
	pruneExpiredGrants();
	if ([...brainState.grants.values()].some((grant) => grant.kind === 'browser'))
		throw new BrainAccessError('Brain already has a DevHarbour browser. Revoke it first.', 409);
	const size = options.size ?? BRAIN_BROWSER_DEFAULT_SIZE;
	const token = createSession();
	browserAuthTokens.add(token);
	const endAuth = () => {
		browserAuthTokens.delete(token);
		revokeSession(token);
	};
	let session: BrowserSession;
	try {
		session = await openBrowserSession({
			startPath: options.startPath,
			viewport: { width: size.width, height: size.height },
			cookie: { name: AUTH_COOKIE_NAME, value: token },
			revokeAuth: endAuth
		});
	} catch (cause) {
		endAuth();
		throw cause;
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
				exposure: browserExposure(browserOrigin(), options.allowInput),
				allowScreenshot: true,
				allowInput: options.allowInput
			},
			options.minutes,
			Date.now(),
			options.automatic ?? false
		);
		bindBrowserSession(session, grant.id);
		return grant;
	} catch (cause) {
		await discardBrowserSession(session);
		throw cause;
	}
}

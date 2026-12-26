import { error, json } from '@sveltejs/kit';
import {
	BRAIN_GRANT_MINUTES,
	type BrainGrantMinutes,
	BRAIN_BROWSER_DEFAULT_SIZE,
	brainBrowserSize
} from '$lib/brainTypes';
import { grantView } from '$lib/server/brain/access';
import { openBrowserGrant } from '$lib/server/brain/browserGrant';
import { brainHttpError } from '$lib/server/brain/http';
import { brainState } from '$lib/server/brain/state';
import { DisplayInputError } from '$lib/server/displayInput';
import { ScreenshotError } from '$lib/server/vncScreenshot';
import type { RequestHandler } from './$types';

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
	try {
		const grant = await openBrowserGrant({
			minutes: minutes as BrainGrantMinutes,
			allowInput,
			startPath,
			size
		});
		return json(grantView(grant), { status: 201 });
	} catch (cause) {
		if (cause instanceof DisplayInputError) throw error(400, cause.message);
		if (cause instanceof ScreenshotError) throw error(cause.status, cause.message);
		brainHttpError(cause);
	}
};

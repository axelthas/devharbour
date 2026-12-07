import { guidedResponse } from '$lib/server/devbootstrapApi';
import { installPreflight, startInstall } from '$lib/server/bootstrapInstall';
import type { RequestHandler } from './$types';

/** Checks before Dev Bootstrap is installed. */
export const GET: RequestHandler = () => guidedResponse(() => installPreflight());

/** Start the installer in a terminal session. Returns `{ sessionId }`. */
export const POST: RequestHandler = () =>
	guidedResponse(async () => ({ sessionId: await startInstall() }), 201);

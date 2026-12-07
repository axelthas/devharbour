import { guidedResponse } from '$lib/server/devbootstrapApi';
import { listGuidedRuns, startGuidedRun } from '$lib/server/guidedRuns';
import type { RequestHandler } from './$types';

/** Guided runs that are not dismissed, newest first. */
export const GET: RequestHandler = () => guidedResponse(() => listGuidedRuns());

/** Start `apply` for `{ planId }`, a plan that this server made. */
export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => ({}));
	return guidedResponse(() => startGuidedRun(body?.planId), 201);
};

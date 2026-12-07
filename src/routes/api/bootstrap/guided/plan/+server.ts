import { createPlan, guidedResponse } from '$lib/server/devbootstrapApi';
import type { RequestHandler } from './$types';

/** `plan` for a GuidedPlanInput. The server writes the request; nothing is written to disk. */
export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => null);
	return guidedResponse(() => createPlan(body, request.signal));
};

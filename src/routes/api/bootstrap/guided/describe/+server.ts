import { describeSolution, guidedResponse } from '$lib/server/devbootstrapApi';
import type { RequestHandler } from './$types';

/**
 * `describe` for `{ solution, ref }`. POST, because it contacts the Git remote and can
 * take longer than a bounded read. It writes nothing.
 */
export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => ({}));
	return guidedResponse(() => describeSolution(body?.solution, body?.ref, request.signal));
};

import { guidedResponse } from '$lib/server/devbootstrapApi';
import { dismissGuidedRun, readGuidedRun } from '$lib/server/guidedRuns';
import type { RequestHandler } from './$types';

/** Progress, result and output tail of one guided run. */
export const GET: RequestHandler = ({ params }) => guidedResponse(() => readGuidedRun(params.id));

/** Forget an ended run. The folder stays. */
export const DELETE: RequestHandler = ({ params }) =>
	guidedResponse(async () => {
		await dismissGuidedRun(params.id);
		return { success: true };
	});

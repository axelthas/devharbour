import { guidedResponse } from '$lib/server/devbootstrapApi';
import { cancelGuidedRun } from '$lib/server/guidedRuns';
import type { RequestHandler } from './$types';

/** Send SIGTERM to a running guided run. Dev Bootstrap keeps its files. */
export const POST: RequestHandler = ({ params }) =>
	guidedResponse(() => cancelGuidedRun(params.id));

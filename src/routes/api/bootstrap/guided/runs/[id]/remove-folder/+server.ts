import { guidedResponse } from '$lib/server/devbootstrapApi';
import { removeGuidedFolder } from '$lib/server/guidedRuns';
import type { RequestHandler } from './$types';

/** Remove the folder of a failed or cancelled guided run, on the operator's request. */
export const POST: RequestHandler = ({ params }) =>
	guidedResponse(() => removeGuidedFolder(params.id));

import { validateRepoPath } from '$lib/server/repoPath';
import { checkoutRepoRef } from '$lib/server/repoRefs';
import type { RequestHandler } from './$types';

/**
 * Check out a local branch (`branch`), a remote-tracking branch (`remote`) or a tag (`tag`)
 * in one repository below WORKSPACE_ROOT. A dirty working tree needs `force`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json();
	const repoPath = validateRepoPath(body.path);
	return checkoutRepoRef(repoPath, body);
};

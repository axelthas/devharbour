import { resolveBootstrapRepo } from '$lib/server/bootstrap';
import { checkoutRepoRef } from '$lib/server/repoRefs';
import type { RequestHandler } from './$types';

/**
 * Check out a local branch (`branch`), a remote-tracking branch (`remote`) or a tag (`tag`)
 * in the active bootstrap provider checkout. A dirty working tree needs `force`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const repoPath = await resolveBootstrapRepo();
	return checkoutRepoRef(repoPath, await request.json());
};

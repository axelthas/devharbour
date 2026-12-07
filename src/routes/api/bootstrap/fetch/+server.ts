import { json, error } from '@sveltejs/kit';
import { resolveBootstrapRepo } from '$lib/server/bootstrap';
import { gitFailureMessage, gitFetch } from '$lib/server/git';
import type { RequestHandler } from './$types';

/** Fetch all remotes of the bootstrap provider checkout and prune deleted remote branches. */
export const POST: RequestHandler = async () => {
	const repoPath = await resolveBootstrapRepo();
	try {
		const output = await gitFetch(repoPath);
		return json({ success: true, output });
	} catch (cause) {
		throw error(502, gitFailureMessage(cause));
	}
};

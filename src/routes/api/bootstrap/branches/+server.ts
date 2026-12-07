import { json, error, isHttpError } from '@sveltejs/kit';
import { resolveBootstrapRepo } from '$lib/server/bootstrap';
import { readRepoRefs } from '$lib/server/repoRefs';
import type { RequestHandler } from './$types';

/** Branches, tags and ordered refs of the active bootstrap provider checkout. */
export const GET: RequestHandler = async () => {
	const repoPath = await resolveBootstrapRepo();
	try {
		return json(await readRepoRefs(repoPath));
	} catch (err: unknown) {
		if (isHttpError(err)) throw err;
		const message = err instanceof Error ? err.message : 'Unknown error';
		throw error(500, message);
	}
};

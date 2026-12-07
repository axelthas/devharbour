import { json, error } from '@sveltejs/kit';
import { validateRepoPath } from '$lib/server/repoPath';
import { readRepoRefs } from '$lib/server/repoRefs';
import type { RequestHandler } from './$types';

/** Branches, tags and ordered refs of one repository below WORKSPACE_ROOT. */
export const GET: RequestHandler = async ({ url }) => {
	const repoPath = validateRepoPath(url.searchParams.get('path'));
	try {
		return json(await readRepoRefs(repoPath));
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : 'Unknown error';
		throw error(500, message);
	}
};

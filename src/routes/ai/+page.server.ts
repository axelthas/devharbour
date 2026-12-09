/** Validate direct workspace launches. The retired folder browser returns to Home. */
import { error, redirect } from '@sveltejs/kit';
import { aiDirectory } from '$lib/server/aiPaths';
import { validAiId } from '$lib/server/aiSessions';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const tool = url.searchParams.get('tool');
	const launch = url.searchParams.get('launch');
	if (tool === null && launch === null) redirect(303, '/');
	if ((tool !== 'opencode' && tool !== 'openchamber') || !validAiId(launch))
		error(400, 'Open a new AI window from the dashboard.');
	const root = process.env.WORKSPACE_ROOT ?? '/workspaces';
	try {
		return {
			path: await aiDirectory(root, url.searchParams.get('path') ?? root),
			viewer: { tool, launch }
		};
	} catch {
		error(400, 'Select a readable directory inside the mounted workspace.');
	}
};

import { json } from '@sveltejs/kit';
import { listWebAppSummaries } from '$lib/server/artifacts/webapps';
import { runningArtifacts } from '$lib/runningArtifacts';
import type { RequestHandler } from './$types';

/** The web apps with a runner, for the dock. The response has no Docker IDs or paths. */
export const GET: RequestHandler = async () =>
	json(runningArtifacts(await listWebAppSummaries()), {
		headers: { 'cache-control': 'no-store' }
	});

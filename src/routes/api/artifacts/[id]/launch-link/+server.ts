import { parseArtifactLaunch } from '$lib/artifactLaunch';
import { findWebAppLaunch } from '$lib/server/artifacts/webapps';
import { launchTailscaleArtifact } from '$lib/server/tailscaleServiceRuntime';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Allocate or retrieve an authenticated app link without opening or starting a runner. */
export const POST: RequestHandler = async ({ params, url }) => {
	const headers = { 'cache-control': 'private, no-store' };
	const launch = parseArtifactLaunch(url.searchParams.get('kind'), url.searchParams.get('ref'));
	if (!launch || !/^[a-f0-9]{64}$/.test(params.id) || !(await findWebAppLaunch(params.id, launch)))
		return json({ message: 'App, branch, or version not found.' }, { status: 404, headers });
	try {
		return json({ url: await launchTailscaleArtifact(params.id, launch) }, { headers });
	} catch {
		return json(
			{
				message:
					'Stable private app HTTPS is unavailable. Check Tailscale Serve and the reserved app ports, then retry.'
			},
			{ status: 409, headers }
		);
	}
};

import { error } from '@sveltejs/kit';
import { ARTIFACT_SERVICE_PORT } from '$lib/server/artifacts/bridge';
import { openWebApp } from '$lib/server/artifacts/webapps';
import { dockFrameResponse } from '$lib/server/dockFrame';
import { localServiceDock } from '$lib/server/localServiceDock';
import { launchTailscaleService } from '$lib/server/tailscaleServiceRuntime';
import type { RequestHandler } from './$types';

/** Provide only an authenticated frame for a live runner of this installed app. */
export const GET: RequestHandler = async ({ url, params, request }) => {
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(404, 'Web app not found.');
	const commit = url.searchParams.get('commit') ?? undefined;
	if (commit !== undefined && !/^[a-f0-9]{40}$/.test(commit)) error(404, 'Version not found.');
	const named = url.searchParams.get('branch') ?? '';
	const branch = /^[a-z0-9][a-z0-9-]{0,39}$/.test(named) ? named : undefined;
	const runner = await openWebApp(
		params.id,
		url.searchParams.get('draft') === '1' ? (branch ?? true) : false,
		commit
	).catch(() => undefined);
	if (!runner) error(409, 'The web app is not running. Stop it and start it again.');
	const local = localServiceDock();
	try {
		if (local)
			return dockFrameResponse(
				await local.launch(
					url,
					runner,
					ARTIFACT_SERVICE_PORT,
					'/',
					request.headers.get('cookie') ?? undefined,
					true
				)
			);
		const target = new URL(await launchTailscaleService(runner, ARTIFACT_SERVICE_PORT));
		if (
			target.protocol !== 'https:' ||
			target.origin === new URL(process.env.ORIGIN || url.origin).origin ||
			target.origin === url.origin
		) {
			throw new Error('Web app origin is not isolated.');
		}
		return dockFrameResponse(target);
	} catch {
		error(
			409,
			'Enable Local app viewing or Tailscale service origins in Settings to open web apps.'
		);
	}
};

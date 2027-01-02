import { artifactLaunchPath, parseArtifactLaunch } from '$lib/artifactLaunch';
import {
	findWebAppLaunch,
	missingWebAppNetworks,
	resolveWebAppLaunchRunner,
	startWebAppLaunch
} from '$lib/server/artifacts/webapps';
import { AUTH_COOKIE_NAME, isSessionValid } from '$lib/server/auth';
import { passwordSignIn } from '$lib/server/passwordSignIn';
import { launchTailscaleArtifact } from '$lib/server/tailscaleServiceRuntime';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const trailingSlash = 'always';

/** Preserve the requested selector across sign-in, recovery, and retries. */
function selection(id: string, url: URL) {
	const launch = parseArtifactLaunch(url.searchParams.get('kind'), url.searchParams.get('ref'));
	if (!/^[a-f0-9]{64}$/.test(id) || !launch) error(404, 'App or runner not found.');
	const path = artifactLaunchPath(id, launch);
	return { launch, path, query: new URL(path, url).searchParams.toString() };
}

/** Render only sign-in or a recovery screen. A running app is always its own document. */
export const load: PageServerLoad = async ({ cookies, params, url, setHeaders }) => {
	const { launch, query } = selection(params.id, url);
	setHeaders({ 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' });
	if (!isSessionValid(cookies.get(AUTH_COOKIE_NAME))) return { app: null, id: params.id, query };
	const app = await findWebAppLaunch(params.id, launch);
	if (!app) error(404, 'This app, branch, or version is no longer installed.');
	const target = await launchTailscaleArtifact(app.id, launch).catch(() => null);
	const label =
		launch.kind === 'release'
			? 'Selected installed release'
			: launch.kind === 'branch'
				? `Branch: ${launch.ref}`
				: `Version: ${Object.entries(app.installedVersions ?? {}).find(([, commit]) => commit === launch.ref)?.[0] ?? launch.ref.slice(0, 12)}`;
	if (target && url.searchParams.get('retry') !== '1') {
		redirect(303, target, { external: [new URL(target).origin] });
	}
	const running = target
		? Boolean(await resolveWebAppLaunchRunner(params.id, launch).catch(() => null))
		: false;
	const missingNetworks = await missingWebAppNetworks(app).catch(() => []);
	return {
		app: { name: app.name, commit: app.commit, label },
		id: params.id,
		query,
		target,
		running,
		missingNetworks
	};
};

export const actions: Actions = {
	/** Collect the dashboard password only on the dashboard origin. */
	signIn: async (event) => {
		const { path } = selection(event.params.id, event.url);
		return passwordSignIn(event, (await event.request.formData()).get('password'), path);
	},
	/** Start only the requested runner, after an explicit authenticated POST. */
	start: async ({ params, url, cookies, request }) => {
		const { launch, path } = selection(params.id, url);
		if (!isSessionValid(cookies.get(AUTH_COOKIE_NAME)))
			return fail(401, { message: 'Sign in again to start this runner.' });
		const app = await findWebAppLaunch(params.id, launch);
		if (!app) error(404, 'This app, branch, or version is no longer installed.');
		const form = await request.formData();
		const commit = form.get('commit');
		if (launch.kind === 'release' && commit !== app.commit)
			return fail(409, { message: 'The selected release changed. Refresh and try again.' });
		try {
			await launchTailscaleArtifact(params.id, launch);
			await startWebAppLaunch(params.id, launch, app.commit);
		} catch {
			return fail(409, {
				message:
					'Could not start this runner. Check its status and service connections in desktop Artifacts, then retry.'
			});
		}
		const missing = await missingWebAppNetworks(app).catch(() => []);
		redirect(303, missing.length ? `${path}${path.includes('?') ? '&' : '?'}retry=1` : path);
	}
};

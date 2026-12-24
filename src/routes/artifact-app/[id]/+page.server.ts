import { artifactLaunchPath } from '$lib/artifactLaunch';
import {
	findWebApp,
	selectedWebAppRunKey,
	startWebApp,
	webAppThemeColor
} from '$lib/server/artifacts/webapps';
import { AUTH_COOKIE_NAME, isSessionValid } from '$lib/server/auth';
import { passwordSignIn } from '$lib/server/passwordSignIn';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const trailingSlash = 'always';

/** Reject invalid IDs before looking up any app. */
function appPath(id: string) {
	if (!/^[a-f0-9]{64}$/.test(id)) error(404, 'Web app not found.');
	return artifactLaunchPath(id);
}

/** Expose only sign-in until authenticated. Opening a launch URL never starts a runner. */
export const load: PageServerLoad = async ({ cookies, params, url, setHeaders }) => {
	const path = appPath(params.id);
	setHeaders({ 'cache-control': 'private, no-store' });
	const install = url.searchParams.get('install') === '1';
	if (!isSessionValid(cookies.get(AUTH_COOKIE_NAME))) return { app: null, path, install };
	const app = await findWebApp(params.id);
	if (!app) error(404, 'This web app is no longer installed on this host.');
	return {
		path,
		install,
		https: url.protocol === 'https:',
		app: {
			id: app.id,
			name: app.name,
			commit: app.commit,
			themeColor: await webAppThemeColor(app.id, app.commit),
			runKey: install ? null : await selectedWebAppRunKey(app)
		}
	};
};

export const actions: Actions = {
	/** Sign in without leaving the installed app's navigation scope. */
	signIn: async (event) => {
		const path = appPath(event.params.id);
		const form = await event.request.formData();
		return passwordSignIn(
			event,
			form.get('password'),
			form.get('install') === '1' ? `${path}?install=1` : path
		);
	},
	/** Start only the current selected commit, after an explicit authenticated POST. */
	start: async ({ params, cookies, request }) => {
		const path = appPath(params.id);
		if (!isSessionValid(cookies.get(AUTH_COOKIE_NAME)))
			return fail(401, { message: 'Sign in again to start the app.' });
		const app = await findWebApp(params.id);
		if (!app) error(404, 'This web app is no longer installed on this host.');
		const form = await request.formData();
		if (form.get('commit') !== app.commit)
			return fail(409, { message: 'The selected version changed. Try Start app again.' });
		try {
			await startWebApp(app.id, app.commit);
		} catch {
			return fail(409, {
				message:
					'Could not start the app. Check its service connections in DevHarbour and try again.'
			});
		}
		redirect(303, path);
	}
};

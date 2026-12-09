/** First-run setup page: set the login password with the one-time code of the host command. */
import { AUTH_COOKIE_NAME, createSession } from '$lib/server/auth';
import { completeSetup, setupPending } from '$lib/server/firstRunSetup';
import { SettingsError } from '$lib/server/settings';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

/**
 * The defaults that the first start selected. They show only while a setup code is
 * pending, so that a later visitor without a session learns nothing about the host.
 */
function decided(): [string, string][] {
	let host = '';
	try {
		host = new URL(process.env.ORIGIN ?? '').hostname;
	} catch {
		/* No origin: a direct local start. */
	}
	const local = !host || ['localhost', '127.0.0.1', '[::1]'].includes(host);
	return [
		['Reach', local ? 'This computer only' : host],
		['Workspace folder', process.env.WORKSPACE_ROOT || 'Not set'],
		['SSH agent', process.env.SSH_AUTH_SOCK ? 'Connected' : 'Not connected'],
		['Tailscale', process.env.TAILSCALE_SOCKET ? 'On' : 'Off until you set it up']
	];
}

export const load: PageServerLoad = () => {
	const pending = setupPending();
	return { pending, decided: pending ? decided() : [] };
};

export const actions: Actions = {
	default: async ({ cookies, request, url }) => {
		const form = await request.formData();
		const code = form.get('code');
		const password = form.get('password');
		const repeat = form.get('repeat');
		if (typeof code !== 'string' || typeof password !== 'string' || typeof repeat !== 'string')
			return fail(400, { message: 'Enter a password.' });
		if (!code || code.length > 128)
			return fail(400, { message: 'The setup code is missing. Open the complete setup link.' });
		if (password !== repeat) return fail(400, { message: 'The passwords differ.' });
		if (password.length < 12)
			return fail(400, { message: 'Use a password with at least 12 characters.' });
		let result;
		try {
			result = await completeSetup(code, password);
		} catch (error) {
			return fail(400, {
				message: error instanceof SettingsError ? error.message : 'The password could not be saved.'
			});
		}
		if (result === 'unavailable')
			return fail(409, {
				message: 'This setup link is used or expired. Run devharbour reset-password on the host.'
			});
		if (result === 'wrong-code')
			return fail(400, {
				message: 'The setup code is not correct. Open the newest setup link.'
			});
		cookies.set(AUTH_COOKIE_NAME, createSession(), {
			httpOnly: true,
			path: '/',
			sameSite: 'strict',
			secure: url.protocol === 'https:'
		});
		// The empty fragment replaces the fragment of the setup link, so the used code
		// does not stay in the address bar.
		redirect(303, '/#');
	}
};

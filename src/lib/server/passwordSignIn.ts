import { AUTH_COOKIE_NAME, createSession, validatePassword } from './auth.js';
import { fail, redirect, type RequestEvent } from '@sveltejs/kit';

/** Validate and throttle sign-in in the same way in the dashboard and installed apps. */
export async function passwordSignIn(
	{ cookies, getClientAddress, url }: Pick<RequestEvent, 'cookies' | 'getClientAddress' | 'url'>,
	password: FormDataEntryValue | null,
	next: string
) {
	if (typeof password !== 'string') return fail(400, { message: 'Invalid password', next });
	const result = await validatePassword(password, getClientAddress());
	if (result === 'throttled')
		return fail(429, { message: 'Too many attempts. Try again in one minute.', next });
	if (result === 'invalid') return fail(400, { message: 'Invalid password', next });
	cookies.set(AUTH_COOKIE_NAME, createSession(), {
		httpOnly: true,
		path: '/',
		sameSite: 'strict',
		secure: url.protocol === 'https:'
	});
	redirect(303, next);
}

/**
 * Settings as a page of its own, for the phone layout. The desktop layout shows
 * Settings in its main area, so a desktop browser goes there.
 */
import { redirect } from '@sveltejs/kit';
import { INTERFACE_COOKIE_NAME, preferredInterface } from '$lib/interfacePreference';
import { readSettings } from '$lib/server/settings';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async ({ cookies, request, setHeaders }) => {
	const choice = preferredInterface(
		cookies.get(INTERFACE_COOKIE_NAME),
		request.headers.get('user-agent')
	);
	if (choice !== 'mobile') redirect(307, '/apps/devharbour/settings');
	setHeaders({ 'Cache-Control': 'no-store' });
	return { settings: await readSettings() };
};

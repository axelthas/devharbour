import { passwordSignIn } from '$lib/server/passwordSignIn';
import { setupPending } from '$lib/server/firstRunSetup';
import { safeRedirectTarget } from '$lib/server/requestPolicy';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => ({
	next: safeRedirectTarget(url.searchParams.get('next')),
	// True until the operator uses the one-time setup link of the first start.
	setupPending: setupPending()
});
export const actions: Actions = {
	default: async (event) => {
		const form = await event.request.formData();
		return passwordSignIn(event, form.get('password'), safeRedirectTarget(form.get('next')));
	}
};

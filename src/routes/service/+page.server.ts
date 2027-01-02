import { redirect } from '@sveltejs/kit';
import { loadServiceViewer } from '$lib/server/serviceViewer';
import type { PageServerLoad } from './$types';

/** Open a validated dedicated service origin without its viewer chrome. */
export const load: PageServerLoad = async ({ url }) => {
	const result = await loadServiceViewer(url);
	if (
		process.env.TAILSCALE_SOCKET &&
		url.searchParams.get('destination') === 'direct' &&
		result.viewer.kind === 'proxy' &&
		result.viewer.containerId
	) {
		const target = result.viewer.target;
		redirect(303, target, { external: [new URL(target, url).origin] });
	}
	return result;
};

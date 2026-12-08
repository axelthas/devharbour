/** Branches and tags of the DevHarbour repository for the local build setting. */
import { json } from '@sveltejs/kit';
import { listSourceRefs } from '$lib/server/sourceRefs';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store' };

export const GET: RequestHandler = async ({ url }) => {
	try {
		return json(await listSourceRefs(url.searchParams.get('refresh') === '1'), { headers });
	} catch {
		return json(
			{
				message:
					'The DevHarbour repository did not answer. Check the network of the host, or type the branch or tag.'
			},
			{ status: 502, headers }
		);
	}
};

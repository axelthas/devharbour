/** Published versions of the DevHarbour image for the published image setting. */
import { json } from '@sveltejs/kit';
import { listImageTags } from '$lib/server/imageTags';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store' };

export const GET: RequestHandler = async ({ url }) => {
	try {
		return json(await listImageTags(url.searchParams.get('refresh') === '1'), { headers });
	} catch {
		return json(
			{
				message:
					'The image registry did not answer. Check the network of the host, or type the version.'
			},
			{ status: 502, headers }
		);
	}
};

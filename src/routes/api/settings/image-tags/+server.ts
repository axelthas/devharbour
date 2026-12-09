/** Published versions of the DevHarbour image for the published image setting. */
import { error, json } from '@sveltejs/kit';
import { imageTagsResponse, listImageTags } from '$lib/server/imageTags';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store' };
const UNREACHABLE =
	'The image registry did not answer. Check the network of the host, or type the version.';

/** The dated versions, newest first, in the response shape of the Git ref menu. */
export const GET: RequestHandler = async () => {
	try {
		return json(imageTagsResponse(await listImageTags()), { headers });
	} catch {
		throw error(502, UNREACHABLE);
	}
};

/** Read the versions again (the Fetch button of the menu). */
export const POST: RequestHandler = async () => {
	try {
		const { versions } = await listImageTags(true);
		const count = versions.length;
		return json(
			{ success: true, message: `Read ${count} ${count === 1 ? 'version' : 'versions'}.` },
			{ headers }
		);
	} catch {
		throw error(502, UNREACHABLE);
	}
};

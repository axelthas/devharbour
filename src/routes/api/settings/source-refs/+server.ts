/** Branches and tags of the DevHarbour repository for the local build setting. */
import { error, json } from '@sveltejs/kit';
import { gitFailureMessage } from '$lib/server/git';
import { fetchSourceRefs, readSourceRefs } from '$lib/server/sourceRefs';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store' };
const UNREACHABLE =
	'The DevHarbour repository did not answer. Check the network of the host, or type the branch or tag.';

/** The dated refs, newest first, in the response shape of the Git ref menu. */
export const GET: RequestHandler = async () => {
	try {
		return json(await readSourceRefs(), { headers });
	} catch {
		throw error(502, UNREACHABLE);
	}
};

/** Fetch the refs again (the Fetch button of the menu). */
export const POST: RequestHandler = async () => {
	try {
		return json({ success: true, output: await fetchSourceRefs() }, { headers });
	} catch (cause) {
		throw error(502, gitFailureMessage(cause));
	}
};

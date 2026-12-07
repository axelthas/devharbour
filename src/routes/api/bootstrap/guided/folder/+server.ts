import { folderState, guidedResponse } from '$lib/server/devbootstrapApi';
import type { RequestHandler } from './$types';

/** State of one folder name below the workspace root: absent, empty, exists or invalid. */
export const GET: RequestHandler = ({ url }) =>
	guidedResponse(async () => {
		const name = url.searchParams.get('name') ?? '';
		return { name, state: await folderState(name) };
	});

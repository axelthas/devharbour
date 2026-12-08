/** Clone a repository into one workspace folder below the workspace root. */
import { json } from '@sveltejs/kit';
import { WORKSPACE_ROOT } from '$lib/server/workspaces';
import { cloneRepository, WorkspaceError, workspaceFolder } from '$lib/server/workspaceCreate';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	try {
		const body = await request.json().catch(() => ({}));
		const path = await cloneRepository(workspaceFolder(WORKSPACE_ROOT, body?.workspace), body?.url);
		return json({ path });
	} catch (cause) {
		if (cause instanceof WorkspaceError)
			return json({ message: cause.message }, { status: cause.status });
		throw cause;
	}
};

import { json, error } from '@sveltejs/kit';
import { rm } from 'node:fs/promises';
import { loadMergedWorkspaces, WORKSPACE_ROOT } from '$lib/server/workspaces';
import { getActiveRuns, removeBootstrapRun } from '$lib/server/bootstrapRuns';
import { getActiveBuilds, removeDevcontainerBuild } from '$lib/server/devcontainerBuilds';
import { getActiveComposeRuns, removeComposeRun } from '$lib/server/composeRuns';
import { createWorkspace, WorkspaceError } from '$lib/server/workspaceCreate';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	return json(await loadMergedWorkspaces());
};

/** Create an empty workspace folder with `name` below the workspace root. */
export const POST: RequestHandler = async ({ request }) => {
	try {
		const body = await request.json().catch(() => ({}));
		return json({ path: await createWorkspace(WORKSPACE_ROOT, body?.name) }, { status: 201 });
	} catch (cause) {
		if (cause instanceof WorkspaceError)
			return json({ message: cause.message }, { status: cause.status });
		throw cause;
	}
};

export const DELETE: RequestHandler = async ({ request }) => {
	const { path } = await request.json();

	if (typeof path !== 'string' || !path.startsWith(WORKSPACE_ROOT + '/')) {
		throw error(400, 'Invalid workspace path');
	}

	// Prevent path traversal
	const normalized = new URL('file://' + path).pathname;
	if (!normalized.startsWith(WORKSPACE_ROOT + '/')) {
		throw error(400, 'Invalid workspace path');
	}

	try {
		await rm(normalized, { recursive: true, force: true });
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : 'Unknown error';
		throw error(500, message);
	}

	// Remove any in-memory bootstrap runs whose workspace path matches the deleted path.
	// Without this the placeholder would reappear on the next poll.
	for (const run of getActiveRuns()) {
		if (run.workspacePath === normalized || run.workspacePath.startsWith(normalized + '/')) {
			removeBootstrapRun(run.id);
		}
	}

	// Remove any in-memory devcontainer builds for repos under the deleted workspace.
	for (const build of getActiveBuilds()) {
		if (build.repoPath === normalized || build.repoPath.startsWith(normalized + '/')) {
			removeDevcontainerBuild(build.id);
		}
	}

	// Release Compose run tracking for repos under the deleted workspace. Containers that
	// Compose already created are not removed; they remain visible under Docker Services.
	for (const run of getActiveComposeRuns()) {
		if (run.repoPath === normalized || run.repoPath.startsWith(normalized + '/')) {
			void removeComposeRun(run.id).catch(() => {});
		}
	}

	return json({ success: true });
};

/** Editor sessions: status for the dashboard, and start of a container or workspace editor. */
import { error, json } from '@sveltejs/kit';
import { EDITOR_UNAVAILABLE, type EditorStatus } from '$lib/editorTypes';
import { editorAvailable } from '$lib/server/editor/availability';
import { CODE_SERVER_VERSION } from '$lib/server/editor/runtime';
import { listEditors, startEditor } from '$lib/server/editor/sessions';
import { containerEditorSpec, EditorTargetError } from '$lib/server/editor/targets';
import { workspaceEditorSpec, WorkspaceEditorError } from '$lib/server/editor/workspace';
import type { RequestHandler } from './$types';

const headers = { 'cache-control': 'no-store' };

export const GET: RequestHandler = () => {
	const available = editorAvailable();
	return json(
		{
			available,
			...(available ? {} : { reason: EDITOR_UNAVAILABLE }),
			version: CODE_SERVER_VERSION,
			sessions: listEditors()
		} satisfies EditorStatus,
		{ headers }
	);
};

/** Start the editor of `{ container: id }`, or the workspace editor with `{ workspace: true }`. */
export const POST: RequestHandler = async ({ request }) => {
	if (!editorAvailable()) error(409, EDITOR_UNAVAILABLE);
	const body = (await request.json().catch(() => null)) as {
		container?: unknown;
		workspace?: unknown;
	} | null;
	try {
		const spec =
			body?.workspace === true
				? await workspaceEditorSpec(process.env.WORKSPACE_ROOT ?? '/workspaces')
				: typeof body?.container === 'string'
					? await containerEditorSpec(body.container)
					: error(400, 'Name a container or the workspace.');
		return json(startEditor(spec), { headers });
	} catch (cause) {
		if (cause instanceof EditorTargetError) error(cause.status, cause.message);
		if (cause instanceof WorkspaceEditorError) error(409, cause.message);
		if (cause instanceof Error && cause.message.startsWith('Stop an editor first'))
			error(409, cause.message);
		throw cause;
	}
};

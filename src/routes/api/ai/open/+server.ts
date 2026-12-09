/**
 * Authenticated POST opens a directory-scoped UI/PTY. With `session`, the OpenCode TUI continues
 * that Agent session in its own scratch folder; the server reads the folder from OpenCode.
 */
import { error, json } from '@sveltejs/kit';
import { isAgentSession } from '$lib/server/agentSessions';
import { fetchAiChat, openAi } from '$lib/server/aiRuntime';
import { validAiId } from '$lib/server/aiSessions';
import type { RequestHandler } from './$types';

const SESSION_ID = /^ses[A-Za-z0-9_-]{1,120}$/;

/** The scratch folder of an Agent session, or undefined when it is not one. */
async function agentFolder(session: string): Promise<string | undefined> {
	const response = await fetchAiChat(`/api/session/${encodeURIComponent(session)}`);
	if (!response.ok) return undefined;
	const info = ((await response.json()) as { data?: unknown }).data;
	if (!isAgentSession(info)) return undefined;
	return (info as { location: { directory: string } }).location.directory;
}

export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => null);
	if (
		!body ||
		!validAiId(body.launch) ||
		(body.tool !== 'opencode' && body.tool !== 'openchamber') ||
		(body.session === undefined &&
			(typeof body.path !== 'string' || body.path.length > 4096 || body.path.includes('\0'))) ||
		(body.session !== undefined &&
			(typeof body.session !== 'string' ||
				!SESSION_ID.test(body.session) ||
				body.tool !== 'opencode'))
	)
		error(400, 'A directory or session, tool and window identity are required.');
	try {
		if (body.session) {
			const path = await agentFolder(body.session);
			if (!path) error(404, 'Agent session not found.');
			return json(
				await openAi({ launch: body.launch, tool: 'opencode', path, session: body.session }),
				{ headers: { 'Cache-Control': 'no-store' } }
			);
		}
		return json(await openAi({ launch: body.launch, tool: body.tool, path: body.path }), {
			headers: { 'Cache-Control': 'no-store' }
		});
	} catch (cause) {
		if (cause && typeof cause === 'object' && 'status' in cause) throw cause;
		error(503, 'Cannot open AI. Check AI status and container logs.');
	}
};

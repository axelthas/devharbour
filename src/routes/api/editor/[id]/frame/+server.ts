/** Resolve the isolated origin of a running editor, and wrap it for the app area. */
import { json } from '@sveltejs/kit';
import { EDITOR_UNAVAILABLE, validEditorFolder, type EditorViewer } from '$lib/editorTypes';
import { dockFrameResponse } from '$lib/server/dockFrame';
import { editorAvailable } from '$lib/server/editor/availability';
import { EDITOR_SERVICE_PORT, editorSession } from '$lib/server/editor/sessions';
import { localServiceDock } from '$lib/server/localServiceDock';
import { launchTailscaleService } from '$lib/server/tailscaleServiceRuntime';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, params, request }) => {
	const frame = url.searchParams.get('frame') === '1';
	const response = (value: EditorViewer & { direct?: string }) =>
		frame
			? new Response(value.reason ?? 'Editor no longer available.', {
					status: 409,
					headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' }
				})
			: json(value, { headers: { 'cache-control': 'no-store' } });
	const session = /^[a-f0-9]{64}$/.test(params.id) ? editorSession(params.id) : undefined;
	if (!session || session.state !== 'running')
		return response({ reason: 'This editor is not running.' });
	if (!editorAvailable()) return response({ reason: EDITOR_UNAVAILABLE });
	const folder = url.searchParams.get('folder') ?? session.folder;
	const root = process.env.WORKSPACE_ROOT ?? '/workspaces';
	if (
		!validEditorFolder(folder) ||
		(session.kind === 'workspace' && folder !== root && !folder.startsWith(`${root}/`))
	)
		return response({ reason: 'Invalid folder.' });
	const wrapper = `${url.pathname}?${new URLSearchParams({ frame: '1', folder })}`;
	const local = localServiceDock();
	if (local) {
		// Local app viewing: an HTTP origin on a separate .localhost name. The origin accepts only
		// the frame of this dashboard, so there is no direct link for a new tab.
		try {
			const target = await local.launch(
				url,
				session.id,
				EDITOR_SERVICE_PORT,
				`/?folder=${encodeURIComponent(folder)}`,
				request.headers.get('cookie') ?? undefined,
				frame
			);
			return frame ? dockFrameResponse(target, { editor: true }) : response({ target: wrapper });
		} catch {
			return response({ reason: 'DevHarbour could not open a local origin for the editor.' });
		}
	}
	let origin: string;
	try {
		origin = await launchTailscaleService(session.id, EDITOR_SERVICE_PORT);
	} catch (cause) {
		console.error(
			'[editor] Origin allocation failed:',
			cause instanceof Error ? cause.message : ''
		);
		return response({ reason: 'DevHarbour could not allocate an HTTPS origin for the editor.' });
	}
	const target = new URL(`${origin}/`);
	target.searchParams.set('folder', folder);
	const dashboardOrigin = new URL(process.env.ORIGIN || url.origin).origin;
	if (
		target.protocol !== 'https:' ||
		target.origin === dashboardOrigin ||
		target.origin === url.origin
	)
		return response({ reason: 'The editor does not have an isolated HTTPS origin.' });
	if (!frame) return response({ target: wrapper, direct: target.href });
	return dockFrameResponse(target, { editor: true });
};

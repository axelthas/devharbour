/** vscode.dev tunnels: status for the dashboard, and start of the tunnel of a container. */
import { error, json } from '@sveltejs/kit';
import { VSCODE_DEV_DISABLED, type VscodeDevStatus } from '$lib/vscodeDevTypes';
import { containerEditorSpec, EditorTargetError } from '$lib/server/editor/targets';
import { VSCODE_CLI_VERSION } from '$lib/server/vscodeDev/cli';
import { acceptTerms, termsAccepted, vscodeDevEnabled } from '$lib/server/vscodeDev/terms';
import { listTunnels, startTunnel } from '$lib/server/vscodeDev/tunnels';
import type { RequestHandler } from './$types';

const headers = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const enabled = vscodeDevEnabled();
	return json(
		{
			enabled,
			accepted: enabled && (await termsAccepted()),
			version: VSCODE_CLI_VERSION,
			tunnels: enabled ? listTunnels() : []
		} satisfies VscodeDevStatus,
		{ headers }
	);
};

/**
 * Start the tunnel of `{ container: id }`. `{ accept: true }` records that the operator
 * accepted the terms. Without that record the request is refused.
 */
export const POST: RequestHandler = async ({ request }) => {
	if (!vscodeDevEnabled()) error(404, VSCODE_DEV_DISABLED);
	const body = (await request.json().catch(() => null)) as {
		container?: unknown;
		accept?: unknown;
	} | null;
	if (typeof body?.container !== 'string') error(400, 'Name a container.');
	try {
		const spec = await containerEditorSpec(body.container);
		if (spec.artifactBranch)
			error(
				409,
				'vscode.dev sign-in is not isolated from branch processes. Use Editor or desktop VS Code.'
			);
		if (body.accept === true) await acceptTerms();
		if (!(await termsAccepted())) error(409, 'Accept the terms of the tunnel first.');
		return json(startTunnel(spec), { headers });
	} catch (cause) {
		if (cause instanceof EditorTargetError) error(cause.status, cause.message);
		if (cause instanceof Error && cause.message.startsWith('Stop a tunnel first'))
			error(409, cause.message);
		throw cause;
	}
};

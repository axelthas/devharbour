/** Stop one tunnel. With `?remove=1`, also unregister it and sign the CLI out. */
import { error, json } from '@sveltejs/kit';
import { VSCODE_DEV_DISABLED } from '$lib/vscodeDevTypes';
import { vscodeDevEnabled } from '$lib/server/vscodeDev/terms';
import { stopTunnel } from '$lib/server/vscodeDev/tunnels';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = async ({ params, url }) => {
	if (!vscodeDevEnabled()) error(404, VSCODE_DEV_DISABLED);
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(400, 'Invalid tunnel ID.');
	const remove = url.searchParams.get('remove') === '1';
	const result = await stopTunnel(params.id, remove);
	if (!result) error(404, 'Tunnel not found.');
	return json({ success: true, ...(remove ? { unregistered: result.unregistered } : {}) });
};

/** Stop one editor: end code-server in its container and close its bridge. */
import { error, json } from '@sveltejs/kit';
import { stopEditor } from '$lib/server/editor/sessions';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = async ({ params }) => {
	if (!/^[a-f0-9]{64}$/.test(params.id)) error(400, 'Invalid editor ID.');
	if (!(await stopEditor(params.id))) error(404, 'Editor not found.');
	return json({ success: true });
};

import { error, json } from '@sveltejs/kit';
import { revokeAutoAccess } from '$lib/server/brain/autoAccess';
import type { RequestHandler } from './$types';

/** End one authorization. Grants that Brain opened with it end, and their commands stop. */
export const DELETE: RequestHandler = async ({ params }) => {
	if (!revokeAutoAccess(params.id, 'Automatic access stopped by the operator'))
		throw error(404, 'Automatic access has already ended. Refresh the dashboard.');
	return json({ revoked: 1 });
};

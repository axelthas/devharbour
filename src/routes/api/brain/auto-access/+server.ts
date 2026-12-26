import { error, json } from '@sveltejs/kit';
import { BRAIN_AUTO_ACCESS_HOURS, type BrainAutoAccessHours } from '$lib/brainTypes';
import {
	authorizeAutoAccess,
	autoAccessView,
	revokeAllAutoAccess
} from '$lib/server/brain/autoAccess';
import { requiresAcceptance } from '$lib/server/brain/exposure';
import { brainHttpError } from '$lib/server/brain/http';
import { brainState } from '$lib/server/brain/state';
import { inspectBrainTarget } from '$lib/server/brain/targets';
import type { RequestHandler } from './$types';

/**
 * Let Brain grant itself access to the container that the operator reviewed, for a bounded
 * time. The server inspects the container again, so a restart or a changed reach needs a new
 * review. Only the dashboard session reaches this route; the request hook refuses it from a
 * Brain browser.
 */
export const POST: RequestHandler = async ({ request }) => {
	if (!brainState.gateway) throw error(409, 'The Brain MCP endpoint is not enabled.');
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}
	const fields = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
	const { containerId, startedAt, hours, acceptRisks } = fields;
	if (
		typeof containerId !== 'string' ||
		typeof startedAt !== 'string' ||
		typeof acceptRisks !== 'boolean' ||
		!BRAIN_AUTO_ACCESS_HOURS.includes(hours as BrainAutoAccessHours)
	)
		throw error(400, 'Send containerId, startedAt, hours and acceptRisks');
	try {
		const { target } = await inspectBrainTarget(containerId);
		if (target.startedAt !== startedAt)
			throw error(409, 'The container restarted after you reviewed it. Review it again.');
		if (requiresAcceptance(target.exposure) && !acceptRisks)
			throw error(400, 'Accept the listed risks to allow automatic access to this container.');
		const entry = authorizeAutoAccess(target, hours as BrainAutoAccessHours);
		return json(autoAccessView(entry), { status: 201 });
	} catch (cause) {
		brainHttpError(cause);
	}
};

/** End every automatic access authorization and the grants that Brain opened with them. */
export const DELETE: RequestHandler = async () => {
	return json({ revoked: revokeAllAutoAccess('Automatic access stopped by the operator') });
};

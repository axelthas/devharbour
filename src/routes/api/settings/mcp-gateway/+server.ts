/** Human Settings operations for host-defined MCP providers, never a general LAN proxy. */
import { json } from '@sveltejs/kit';
import {
	applyGatewayPolicy,
	gatewaySettingsView,
	gatewayConnectionDetails,
	isGatewayEditError,
	probeGatewayConnection
} from '$lib/server/brain/upstreamConfig';
import { settingsBody, SettingsError } from '$lib/server/settings';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
let probes = 0;

/** Report host connection policy without connecting to an upstream. */
export const GET: RequestHandler = async ({ url }) => {
	try {
		const id = url.searchParams.get('edit');
		if (id !== null) {
			const details = await gatewayConnectionDetails(id);
			return details
				? json(details, { headers })
				: json({ message: 'Connection not configured.' }, { status: 404, headers });
		}
		return json(await gatewaySettingsView(), { headers });
	} catch {
		return json(
			{ message: 'MCP gateway configuration could not be read.' },
			{ status: 409, headers }
		);
	}
};

/** Test only an ID in the host manifest. Never accept a URL, credential or method. */
export const POST: RequestHandler = async ({ request }) => {
	try {
		const body = await settingsBody(request);
		if (Object.keys(body).length !== 1 || typeof body.id !== 'string' || body.id.length > 32)
			throw new SettingsError('A configured connection ID is required.');
		if (probes >= 2) throw new SettingsError('Connection tests are busy. Retry shortly.', 429);
		probes++;
		try {
			const result = await probeGatewayConnection(body.id);
			return result
				? json(result, { headers })
				: json({ message: 'Connection not configured.' }, { status: 404, headers });
		} finally {
			probes--;
		}
	} catch (error) {
		return json(
			{ message: error instanceof SettingsError ? error.message : 'Connection test failed.' },
			{ status: error instanceof SettingsError ? error.status : 502, headers }
		);
	}
};

/** Add an operator-configured connection or apply one configured connection’s policy. */
export const PATCH: RequestHandler = async ({ request, url }) => {
	try {
		const body = await settingsBody(request);
		const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
		if (body.credential !== undefined && url.protocol !== 'https:' && !loopback)
			throw new SettingsError('Open DevHarbour over HTTPS to save a credential.', 403);
		return json(await applyGatewayPolicy(body), { headers });
	} catch (error) {
		const known = error instanceof SettingsError || isGatewayEditError(error);
		return json(
			{ message: known ? error.message : 'Gateway changes could not be saved.' },
			{ status: known ? error.status : 500, headers }
		);
	}
};

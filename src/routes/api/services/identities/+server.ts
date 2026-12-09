/** Authenticated operator edits. Docker, not the browser, supplies the stable key. */
import { error, json } from '@sveltejs/kit';
import docker from '$lib/server/docker';
import {
	parseServiceOverride,
	readServiceOverrides,
	saveServiceOverride,
	serviceOverrideKey
} from '$lib/server/serviceIdentities';
import { validServicePort } from '$lib/serviceIdentity';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => json(await readServiceOverrides());

/** Resolve a currently published TCP port from the request and live Docker state. */
async function target(request: Request) {
	const text = await request.text();
	if (text.length > 4096) error(413, 'Service settings are too large.');
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		error(400, 'Invalid service settings.');
	}
	const { containerId, port, settings } = body ?? {};
	if (
		typeof containerId !== 'string' ||
		!/^[a-f0-9]{12,64}$/.test(containerId) ||
		!validServicePort(port)
	)
		error(400, 'Invalid service port.');
	const info = await docker
		.getContainer(containerId)
		.inspect()
		.catch(() => error(404, 'Container no longer exists.'));
	if (
		!info.Id.startsWith(containerId) ||
		!(
			info.NetworkSettings.Ports?.[port + '/tcp']?.length ||
			info.HostConfig.PortBindings?.[port + '/tcp']?.length
		)
	)
		error(404, 'Container has no published TCP binding for this port.');
	return { key: serviceOverrideKey(info.Config.Labels ?? {}, info.Name, port), settings };
}

export const PUT: RequestHandler = async ({ request }) => {
	const { key, settings } = await target(request);
	const value = parseServiceOverride(settings);
	if (!value)
		error(400, 'Enter a name of 1 to 40 characters and a valid start path, such as / or /docs.');
	await saveServiceOverride(key, value);
	return json({ ...value, source: 'yours' });
};

export const DELETE: RequestHandler = async ({ request }) => {
	const { key } = await target(request);
	await saveServiceOverride(key);
	return new Response(null, { status: 204 });
};

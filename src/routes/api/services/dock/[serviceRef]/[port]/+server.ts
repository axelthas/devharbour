import { json } from '@sveltejs/kit';
import { dockContainer, dockService, type DockViewer } from '$lib/appDock';
import { listDashboardContainers } from '$lib/server/containerDiscovery';
import { dockFrameResponse } from '$lib/server/dockFrame';
import { loadServiceViewer } from '$lib/server/serviceViewer';
import { UNAVAILABLE_REASONS, unavailableText } from '$lib/serviceViewer';
import type { RequestHandler } from './$types';

/** Resolve only live Docker references through the authenticated, isolated service gateway. */
export const GET: RequestHandler = async ({ url, params }) => {
	const frame = url.searchParams.get('frame') === '1';
	const response = (value: DockViewer) =>
		frame
			? new Response(value.reason ?? 'Service no longer available.', {
					status: 409,
					headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' }
				})
			: json(value, { headers: { 'cache-control': 'no-store' } });
	const service = dockService(params.serviceRef, params.port);
	if (!service) return response({ reason: 'Invalid service link.' });
	const container = dockContainer(await listDashboardContainers(), service);
	if (!container) return response({ reason: UNAVAILABLE_REASONS['unknown-container'] });
	if (container.state !== 'running')
		return response({ reason: UNAVAILABLE_REASONS['not-running'] });
	if (!process.env.TAILSCALE_SOCKET) {
		return response({
			reason:
				'In-app viewing needs an isolated HTTPS service origin. Open the service in a new tab instead.'
		});
	}
	const viewerUrl = new URL('/service', url);
	viewerUrl.searchParams.set('cid', container.id);
	viewerUrl.searchParams.set('port', service.port);
	const { viewer } = await loadServiceViewer(viewerUrl);
	if (viewer.kind !== 'proxy' || !viewer.target)
		return response({ reason: unavailableText(viewer) });
	const target = new URL(viewer.target);
	const dashboardOrigin = new URL(process.env.ORIGIN || url.origin).origin;
	if (
		target.protocol !== 'https:' ||
		target.origin === dashboardOrigin ||
		target.origin === url.origin ||
		target.username ||
		target.password
	) {
		return response({ reason: 'The service does not have an isolated HTTPS origin.' });
	}
	if (!frame) return response({ target: `${url.pathname}?frame=1` });
	return dockFrameResponse(target);
};

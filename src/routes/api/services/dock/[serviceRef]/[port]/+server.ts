import { json } from '@sveltejs/kit';
import { dockContainer, dockService, type DockViewer } from '$lib/appDock';
import { listDashboardContainers } from '$lib/server/containerDiscovery';
import { dockFrameResponse } from '$lib/server/dockFrame';
import { localServiceDock } from '$lib/server/localServiceDock';
import { loadServiceViewer } from '$lib/server/serviceViewer';
import { UNAVAILABLE_REASONS, unavailableText } from '$lib/serviceViewer';
import type { RequestHandler } from './$types';

/** Resolve only live Docker references through the authenticated, isolated service gateway. */
export const GET: RequestHandler = async ({ url, params, request }) => {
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
	const local = localServiceDock();
	if (local) {
		try {
			const target = await local.launch(
				url,
				container.id,
				service.port,
				container.serviceIdentities?.[service.port]?.path ?? '/',
				request.headers.get('cookie') ?? undefined,
				frame
			);
			return frame ? dockFrameResponse(target) : response({ target: `${url.pathname}?frame=1` });
		} catch (error) {
			// Name the setting when only the all-interfaces policy refuses the service.
			const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
			return response({
				reason:
					code === 'wildcard-binding-disabled'
						? 'This service is published on all interfaces. Turn on Allow services on all interfaces in Settings, Access, or open it in a new tab.'
						: 'Local app viewing needs an available service that is published on loopback or on all interfaces. Open it in a new tab instead.'
			});
		}
	}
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

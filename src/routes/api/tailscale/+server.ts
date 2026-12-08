/** Tailscale overview for Settings: host checks, the DevHarbour route and all routes. */
import { json } from '@sveltejs/kit';
import { tailscaleOverview } from '$lib/server/tailscaleStatus';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () =>
	json(await tailscaleOverview(), { headers: { 'Cache-Control': 'no-store' } });

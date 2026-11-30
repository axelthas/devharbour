import { json } from '@sveltejs/kit';
import { listDashboardContainers } from '$lib/server/containerDiscovery';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => json(await listDashboardContainers());

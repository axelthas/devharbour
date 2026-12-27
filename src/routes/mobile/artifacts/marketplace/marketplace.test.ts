import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

const { status, list, stage, appReview, installWebApp } = vi.hoisted(() => ({
	status: vi.fn(),
	list: vi.fn(),
	stage: vi.fn(),
	appReview: vi.fn(),
	installWebApp: vi.fn()
}));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('$lib/server/artifacts/marketplace', () => ({
	MarketplaceError: Error,
	marketplace: { status, list }
}));
vi.mock('$lib/server/artifacts/marketplaceInstall', async (original) => ({
	...(await original<typeof import('$lib/server/artifacts/marketplaceInstall')>()),
	installMarketplaceVariant: stage
}));
vi.mock('$lib/server/artifacts/pages', () => ({
	pageLibrary: { list: vi.fn().mockResolvedValue([]) }
}));
vi.mock('$lib/server/artifacts/webapps', () => ({
	appReview,
	installWebApp,
	appServiceTargets: async () => [],
	listWebAppSummaries: async () => [],
	listWebApps: async () => []
}));

const url = new URL('http://localhost/mobile/artifacts/marketplace');
const id = 'a'.repeat(64);
const commit = 'd'.repeat(40);

/** Post one mobile Marketplace form. */
function post(action: keyof typeof actions, params: Record<string, string>) {
	const request = new Request(url, { method: 'POST', body: new URLSearchParams(params) });
	return actions[action]({ request, url } as Parameters<(typeof actions)[typeof action]>[0]);
}

beforeEach(() => vi.resetAllMocks());

describe('mobile Marketplace', () => {
	it('does not browse GitLab without a configured sign-in', async () => {
		status.mockResolvedValue({ hasToken: false });
		await expect(
			load({ url, setHeaders: vi.fn() } as unknown as Parameters<typeof load>[0])
		).resolves.toMatchObject({ state: 'disconnected' });
		expect(list).not.toHaveBeenCalled();
	});

	it('takes a service-dependent variant to its exact staged review', async () => {
		stage.mockResolvedValue({ id, view: 'review' });
		await expect(post('install', { project: '42', tag: 'v1' })).rejects.toMatchObject({
			status: 303,
			location: `${url.pathname}?review=${id}`
		});
		expect(stage).toHaveBeenCalledExactlyOnceWith(42);
		expect(installWebApp).not.toHaveBeenCalled();
	});

	it('returns an installed Page to Library and rejects invalid project IDs', async () => {
		stage.mockResolvedValue({ id, view: 'page' });
		await expect(post('install', { project: '0042' })).resolves.toMatchObject({ status: 400 });
		await expect(post('install', { project: '42' })).rejects.toMatchObject({
			status: 303,
			location: `/mobile/artifacts?installed=${id}`
		});
		expect(stage).toHaveBeenCalledExactlyOnceWith(42);
	});

	it('installs the reviewed revision with only the selected binding', async () => {
		appReview.mockResolvedValue({
			id,
			origin: { projectId: 42 },
			installedRelease: { tag: 'v2', commit },
			manifest: { needs: [{ key: 'events' }] }
		});
		const containerId = 'b'.repeat(64);
		const networkId = 'c'.repeat(64);
		await expect(
			post('approve', { id, events_target: `${containerId}:${networkId}`, events_port: '4222' })
		).rejects.toMatchObject({ status: 303, location: `/mobile/artifacts?installed=${id}` });
		expect(installWebApp).toHaveBeenCalledExactlyOnceWith(id, [
			{ need: 'events', containerId, networkId, port: 4222 }
		]);
	});

	it('does not apply a change review via Marketplace install', async () => {
		appReview.mockResolvedValue({ id, change: { requiresBindings: true } });
		await expect(post('approve', { id })).resolves.toMatchObject({ status: 409 });
		expect(installWebApp).not.toHaveBeenCalled();
	});
});

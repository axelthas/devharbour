import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actions } from './+page.server';

const { find, prepareMarketplaceInstall, installWebApp } = vi.hoisted(() => ({
	find: vi.fn(),
	prepareMarketplaceInstall: vi.fn(),
	installWebApp: vi.fn()
}));

vi.mock('$lib/server/artifacts/marketplace', () => ({
	MarketplaceError: Error,
	marketplace: { find }
}));
vi.mock('$lib/server/artifacts/webapps', () => ({ prepareMarketplaceInstall, installWebApp }));
vi.mock('$lib/server/artifacts/pages', () => ({}));
vi.mock('$lib/server/artifacts/secrets', () => ({}));
vi.mock('$lib/server/artifacts/marketplaceOAuth', () => ({}));
vi.mock('$lib/server/artifacts/sourceBackup', () => ({}));

/** Post the Marketplace install form for a listed project. */
function install() {
	const action = actions.marketplaceInstall;
	const url = new URL('http://localhost/apps/devharbour/artifacts');
	const request = new Request(url, {
		method: 'POST',
		body: new URLSearchParams({ project: '42' })
	});
	return action({ url, request } as Parameters<typeof action>[0]);
}

beforeEach(() => {
	vi.resetAllMocks();
	find.mockResolvedValue({ kind: 'webapp' });
});

describe('Marketplace web app install', () => {
	it('adds a validated app with no service requests to the Library immediately', async () => {
		prepareMarketplaceInstall.mockResolvedValue({ id: 'app-id', manifest: { needs: [] } });
		await expect(install()).rejects.toMatchObject({
			status: 303,
			location: '/apps/devharbour/artifacts?app=app-id'
		});
		expect(prepareMarketplaceInstall).toHaveBeenCalledWith(42);
		expect(installWebApp).toHaveBeenCalledExactlyOnceWith('app-id', []);
	});

	it('asks for service bindings before adding an app that requests a service', async () => {
		prepareMarketplaceInstall.mockResolvedValue({
			id: 'app-id',
			manifest: { needs: [{ key: 'nats', optional: true }] }
		});
		await expect(install()).rejects.toMatchObject({
			status: 303,
			location: '/apps/devharbour/artifacts?review=app-id'
		});
		expect(installWebApp).not.toHaveBeenCalled();
	});
});

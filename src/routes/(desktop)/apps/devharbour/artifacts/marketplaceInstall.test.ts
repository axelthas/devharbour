import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actions } from './+page.server';

const { find, prepareMarketplaceInstall, prepareMarketplaceFork, installWebApp, listWebApps } =
	vi.hoisted(() => ({
		find: vi.fn(),
		prepareMarketplaceInstall: vi.fn(),
		prepareMarketplaceFork: vi.fn(),
		installWebApp: vi.fn(),
		listWebApps: vi.fn()
	}));

vi.mock('$lib/server/artifacts/marketplace', () => ({
	MarketplaceError: Error,
	marketplace: { find }
}));
vi.mock('$lib/server/artifacts/webapps', () => ({
	prepareMarketplaceInstall,
	prepareMarketplaceFork,
	installWebApp,
	listWebApps
}));
vi.mock('$lib/server/artifacts/pages', () => ({ pageLibrary: { list: async () => [] } }));
vi.mock('$lib/server/artifacts/secrets', () => ({}));
vi.mock('$lib/server/artifacts/marketplaceOAuth', () => ({}));
vi.mock('$lib/server/artifacts/sourceBackup', () => ({}));

/** Post the Marketplace install form for a listed project. */
function install(tag?: string) {
	const action = actions.marketplaceInstall;
	const url = new URL('http://localhost/apps/devharbour/artifacts');
	const request = new Request(url, {
		method: 'POST',
		body: new URLSearchParams({ project: '42', ...(tag === undefined ? {} : { tag }) })
	});
	return action({ url, request } as Parameters<typeof action>[0]);
}

beforeEach(() => {
	vi.resetAllMocks();
	find.mockResolvedValue({ kind: 'webapp', tag: 'v3', name: 'Flight board' });
	listWebApps.mockResolvedValue([]);
});

describe('Marketplace web app install', () => {
	it('adds a validated app with no service requests to the Library immediately', async () => {
		prepareMarketplaceInstall.mockResolvedValue({ id: 'app-id', manifest: { needs: [] } });
		await expect(install()).rejects.toMatchObject({
			status: 303,
			location: '/apps/devharbour/artifacts?app=app-id'
		});
		expect(find).toHaveBeenCalledExactlyOnceWith(42);
		expect(prepareMarketplaceInstall).toHaveBeenCalledExactlyOnceWith(42);
		expect(installWebApp).toHaveBeenCalledExactlyOnceWith('app-id', []);
	});

	it('installs the variant and ignores a version from an older page', async () => {
		prepareMarketplaceInstall.mockResolvedValue({ id: 'app-id', manifest: { needs: [] } });
		await expect(install('v1')).rejects.toMatchObject({ status: 303 });
		expect(find).toHaveBeenCalledExactlyOnceWith(42);
		expect(prepareMarketplaceInstall).toHaveBeenCalledExactlyOnceWith(42);
	});

	it('refuses a variant that the Library holds at any version', async () => {
		listWebApps.mockResolvedValue([
			{
				id: 'held',
				commit: 'c9',
				origin: { projectId: 42 },
				installedRelease: { tag: 'v1', commit: 'c1' }
			}
		]);
		const result = await install();
		expect(result).toMatchObject({
			status: 400,
			data: { message: expect.stringContaining('Flight board is already in your Library') }
		});
		expect(prepareMarketplaceInstall).not.toHaveBeenCalled();
	});

	it('installs the variant when the Library holds only a fork of it', async () => {
		listWebApps.mockResolvedValue([
			{ id: 'fork', commit: 'f1', origin: { projectId: 42 }, marketplace: { projectId: 77 } }
		]);
		prepareMarketplaceInstall.mockResolvedValue({ id: 'app-id', manifest: { needs: [] } });
		await expect(install()).rejects.toMatchObject({ status: 303 });
		expect(prepareMarketplaceInstall).toHaveBeenCalledExactlyOnceWith(42);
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

/** Post a fork request explicitly tied to the published commit displayed to the operator. */
function fork() {
	const action = actions.marketplaceFork;
	const url = new URL('http://localhost/apps/devharbour/artifacts');
	const request = new Request(url, {
		method: 'POST',
		body: new URLSearchParams({
			project: '42',
			slug: 'experiment',
			name: 'Experiment',
			namespace: 'sandbox/axel',
			commit: 'a'.repeat(40)
		})
	});
	return action({ url, request } as Parameters<typeof action>[0]);
}

describe('Marketplace fork install', () => {
	it('installs a fork with no service requests as a separate stopped entry', async () => {
		prepareMarketplaceFork.mockResolvedValue({ id: 'fork-id', manifest: { needs: [] } });
		await expect(fork()).rejects.toMatchObject({
			status: 303,
			location: '/apps/devharbour/artifacts?app=fork-id'
		});
		expect(prepareMarketplaceFork).toHaveBeenCalledExactlyOnceWith(42, {
			slug: 'experiment',
			name: 'Experiment',
			namespace: 'sandbox/axel',
			commit: 'a'.repeat(40)
		});
		expect(installWebApp).toHaveBeenCalledExactlyOnceWith('fork-id', []);
	});

	it('does not install a fork that still needs its own service bindings', async () => {
		prepareMarketplaceFork.mockResolvedValue({
			id: 'fork-id',
			manifest: { needs: [{ key: 'nats' }] }
		});
		await expect(fork()).rejects.toMatchObject({
			status: 303,
			location: '/apps/devharbour/artifacts?review=fork-id'
		});
		expect(installWebApp).not.toHaveBeenCalled();
	});
});

/** Browser regressions for the network drawer: choices, preview, and the connect request. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { flushSync, mount, unmount } from 'svelte';
import { fromStore, writable } from 'svelte/store';
import { NetworkActions } from '$lib/networkActions.svelte';
import NetworkChips from './NetworkChips.svelte';
import NetworkDrawer from './NetworkDrawer.svelte';
import TerminalManager from './TerminalManager.svelte';
import type { ContainerData, NetworkData } from '$lib/types';
import '../../routes/layout.css';

const container: ContainerData = {
	id: 'bbbbbbbbbbbb',
	name: '/brave_hopper',
	projectName: 'tas-keflavik',
	state: 'running',
	isDevcontainer: true,
	image: 'vsc-tas-keflavik',
	ports: {},
	localWorkspacePath: '/workspaces/tas/tas-keflavik',
	devcontainerConfigFile: '/workspaces/tas/tas-keflavik/.devcontainer/devcontainer.json',
	networks: [{ name: 'bridge', ip: '172.17.0.4', aliases: [] }]
};

const sandbox: NetworkData = {
	name: 'keflavik_oplan',
	driver: 'bridge',
	subnet: '192.168.103.0/24',
	gateway: '192.168.103.1',
	projects: ['keflavik'],
	endpoints: [
		{
			containerId: '111111111111',
			containerName: 'keflavik-app-fdd-2-1',
			state: 'running',
			isDevcontainer: false,
			ip: '192.168.103.124',
			aliases: [],
			hostname: 'app-fdd-2'
		},
		{
			containerId: '222222222222',
			containerName: 'keflavik-twr-fdd-1-sup-1',
			state: 'exited',
			isDevcontainer: false,
			ip: '192.168.103.101',
			aliases: [],
			hostname: 'twr-fdd-1-sup'
		}
	]
};

const mounted: ReturnType<typeof mount>[] = [];
const targets: HTMLElement[] = [];

/** Mount the drawer open on the test container. */
function drawer(
	props: {
		network?: string;
		seatIp?: string;
		networks?: NetworkData[];
		liveContainer?: { readonly current: ContainerData };
	} = {}
) {
	const target = document.createElement('div');
	document.body.append(target);
	targets.push(target);
	const onClose = vi.fn();
	const onConnected = vi.fn(async () => {});
	const { liveContainer, ...initial } = props;
	mounted.push(
		mount(NetworkDrawer, {
			target,
			props: {
				get container() {
					return liveContainer?.current ?? container;
				},
				networks: [sandbox],
				onClose,
				onConnected,
				...initial
			}
		})
	);
	return { onClose, onConnected };
}

afterEach(async () => {
	for (const component of mounted.splice(0)) await unmount(component);
	for (const target of targets.splice(0)) target.remove();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('Network drawer', () => {
	it.each(['collapsed', 'expanded', 'maximized'])(
		'keeps Connect above the %s terminal with a long network list',
		async (terminalState) => {
			const fetch = vi.fn(async (url: string) =>
				Response.json(
					url.includes('/compose-hosts') ? { sources: [] } : { steps: [], networks: [] }
				)
			);
			vi.stubGlobal('fetch', fetch);
			const networks = Array.from({ length: 20 }, (_, index) => ({
				...sandbox,
				name: `sandbox_${index}`,
				endpoints: []
			}));
			const { onConnected } = drawer({ network: networks[0].name, networks });
			const target = document.createElement('div');
			document.body.append(target);
			targets.push(target);
			// Match the dashboard: the terminal is mounted after the network drawer.
			mounted.push(
				mount(TerminalManager, {
					target,
					props: {
						open: terminalState !== 'collapsed',
						sessions: [],
						activeId: null,
						workspaceRoot: '/workspaces',
						onToggle: vi.fn(),
						onAddSession: vi.fn(),
						onCloseSession: vi.fn(async () => {}),
						onSetActive: vi.fn()
					}
				})
			);
			if (terminalState === 'maximized') {
				// Change only the fixture state; the modal must still intercept pointer input.
				const maximize = document.querySelector<HTMLButtonElement>(
					'button[aria-label="Maximize terminal"]'
				);
				maximize?.click();
			}
			await vi.waitFor(() => {
				const button = document.querySelector<HTMLButtonElement>(
					'div[role="dialog"] footer button:last-child'
				);
				expect(button).not.toBeNull();
				if (!button) return;
				const bounds = button.getBoundingClientRect();
				expect(bounds.top).toBeGreaterThanOrEqual(0);
				expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight);
				expect(bounds.width).toBeGreaterThan(0);
				const hit = document.elementFromPoint(
					bounds.left + bounds.width / 2,
					bounds.top + bounds.height / 2
				);
				expect(hit === button || (hit !== null && button.contains(hit))).toBe(true);
			});
			await page.getByRole('button', { name: 'Connect', exact: true }).click();
			await vi.waitFor(() => expect(onConnected).toHaveBeenCalled());
		}
	);

	it('offers free seats only and previews the exact Docker calls', async () => {
		drawer({ network: 'keflavik_oplan', seatIp: '192.168.103.101' });
		await expect.element(page.getByRole('radio', { name: /twr-fdd-1-sup/ })).toBeChecked();
		await expect.element(page.getByRole('radio', { name: /app-fdd-2/ })).toBeDisabled();
		await expect
			.element(page.getByRole('list', { name: 'Docker calls' }))
			.toHaveTextContent(
				'docker network connect --ip 192.168.103.101 --alias twr-fdd-1-sup keflavik_oplan brave_hopper'
			);
		await expect
			.element(page.getByRole('list', { name: 'Docker calls' }))
			.toHaveTextContent('docker exec -u 0 brave_hopper hostname twr-fdd-1-sup');
	});

	it('keeps other networks unless asked, then disconnects them after the connect', async () => {
		drawer({ network: 'keflavik_oplan' });
		const calls = page.getByRole('list', { name: 'Docker calls' });
		await expect.element(calls).not.toHaveTextContent('disconnect');
		await page.getByRole('checkbox', { name: /Make it the only network/ }).click();
		await expect.element(calls).toHaveTextContent('docker network disconnect bridge brave_hopper');
	});

	it('validates a custom address before anything runs', async () => {
		drawer({ network: 'keflavik_oplan' });
		await page.getByText('Custom', { exact: true }).click();
		await page.getByRole('textbox', { name: 'IP address' }).fill('192.168.103.124');
		await expect.element(page.getByText('Held by keflavik-app-fdd-2-1 (running)')).toBeVisible();
		await expect.element(page.getByRole('button', { name: /^Connect/ })).toBeDisabled();
	});

	it('sends the connect request and reports success to the page', async () => {
		const fetch = vi.fn(async (url: string) =>
			Response.json(
				url.includes('/compose-hosts')
					? { sources: [] }
					: { steps: [], networks: [], hostname: { status: 'set' } }
			)
		);
		vi.stubGlobal('fetch', fetch);
		const { onClose, onConnected } = drawer({
			network: 'keflavik_oplan',
			seatIp: '192.168.103.101'
		});
		await page.getByRole('button', { name: 'Connect as twr-fdd-1-sup' }).click();
		await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
		const [url, init] = (fetch.mock.calls as unknown as [string, RequestInit][]).find(([url]) =>
			url.endsWith('/networks')
		)!;
		expect(url).toBe('/api/containers/bbbbbbbbbbbb/networks');
		expect(JSON.parse(String(init.body))).toEqual({
			network: 'keflavik_oplan',
			ip: '192.168.103.101',
			alias: 'twr-fdd-1-sup',
			onlyNetwork: false,
			setHostname: true
		});
		expect(onConnected).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'bbbbbbbbbbbb' }),
			expect.objectContaining({ network: 'keflavik_oplan' }),
			true
		);
	});

	it.each([false, true])(
		'reviews hosts in the drawer after attach (changes: %s)',
		async (changed) => {
			const source = {
				id: 'a'.repeat(64),
				network: sandbox.name,
				networkId: 'b'.repeat(64),
				project: 'fixture',
				service: 'api',
				name: 'fixture-api-1'
			};
			const actions: unknown[] = [];
			const fetch = vi.fn(async (url: string, options?: RequestInit) => {
				if (url.endsWith('/networks')) {
					actions.push('connect');
					return Response.json({ steps: [], networks: [] });
				}
				if (!options?.method) return Response.json({ sources: [source], active: false });
				const payload = JSON.parse(String(options.body));
				actions.push(payload);
				if (payload.action === 'preview')
					return Response.json({
						revision: 'fresh-preview',
						noWrite: !changed,
						additions: [],
						skipped: [],
						unchanged: changed ? [] : [{ name: 'api', addresses: ['192.0.2.2'] }],
						changes: changed ? [{ name: 'api', before: ['192.0.2.1'], after: ['192.0.2.2'] }] : []
					});
				return Response.json({ active: true });
			});
			vi.stubGlobal('fetch', fetch);
			const { onClose } = drawer({ network: sandbox.name });
			await page
				.getByRole('combobox', { name: 'Import hosts from Compose' })
				.selectOptions(source.id);
			await page.getByRole('button', { name: 'Connect and review hosts' }).click();
			await expect.element(page.getByRole('heading', { name: /Review hosts for/ })).toBeVisible();
			expect(onClose).not.toHaveBeenCalled();
			if (!changed) {
				await expect.element(page.getByText('No hosts changes to apply.')).toBeVisible();
				await expect.element(page.getByRole('button', { name: /^Apply/ })).not.toBeInTheDocument();
				expect(actions).toEqual([
					'connect',
					expect.objectContaining({ action: 'preview', source: source.id })
				]);
				return;
			}
			await expect.element(page.getByText('Current: 192.0.2.1')).toBeVisible();
			expect(actions).toHaveLength(2);
			await page.getByRole('button', { name: 'Apply 1 change' }).click();
			await expect.element(page.getByText('Hosts mappings applied.')).toBeVisible();
			expect(actions[2]).toMatchObject({
				action: 'apply',
				revision: 'fresh-preview',
				replace: true
			});
		}
	);

	it('keeps an open hosts review unchanged during repeated container polling', async () => {
		const source = {
			id: 'a'.repeat(64),
			network: sandbox.name,
			networkId: 'b'.repeat(64),
			project: 'fixture',
			service: 'api',
			name: 'fixture-api-1'
		};
		const responses: string[] = [];
		const fetch = vi.fn(async (url: string, options?: RequestInit) => {
			if (url.endsWith('/networks')) return Response.json({ steps: [], networks: [] });
			if (!options?.method) {
				responses.push('status');
				return Response.json({ sources: [source], active: false });
			}
			const body = JSON.parse(String(options.body));
			responses.push(body.action);
			return Response.json({
				revision: 'reviewed',
				noWrite: true,
				additions: [],
				skipped: [],
				unchanged: [{ name: 'api', addresses: ['192.0.2.2'] }],
				changes: []
			});
		});
		vi.stubGlobal('fetch', fetch);
		const snapshot = writable(container);
		drawer({ network: sandbox.name, liveContainer: fromStore(snapshot) });
		await page
			.getByRole('combobox', { name: 'Import hosts from Compose' })
			.selectOptions(source.id);
		await page.getByRole('button', { name: 'Connect and review hosts' }).click();
		await expect.element(page.getByText('No hosts changes to apply.')).toBeVisible();
		await page.getByText('Matching mappings (1)').click();
		const select = document.querySelector<HTMLSelectElement>('select');
		const details = document.querySelector<HTMLDetailsElement>('details');
		expect(select).not.toBeNull();
		expect(details?.open).toBe(true);
		select?.focus();
		for (let poll = 0; poll < 3; poll++) {
			flushSync(() => snapshot.set(structuredClone(container)));
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(document.querySelector('select')).toBe(select);
			expect(document.querySelector('details')).toBe(details);
			expect(details?.open).toBe(true);
			expect(document.activeElement).toBe(select);
			expect(select?.value).toBe(source.id);
		}
		expect(responses).toEqual(['status', 'status', 'preview']);
	});

	it('keeps the attached-network hosts dialog stable and still allows intentional refresh', async () => {
		const first = {
			id: 'a'.repeat(64),
			network: sandbox.name,
			networkId: 'b'.repeat(64),
			project: 'fixture',
			service: 'api',
			name: 'fixture-api-1'
		};
		const second = { ...first, id: 'c'.repeat(64), service: 'db', name: 'fixture-db-1' };
		const previewed: string[] = [];
		const fetch = vi.fn(async (_url: string, options?: RequestInit) => {
			if (!options?.method) return Response.json({ sources: [first, second], active: false });
			const body = JSON.parse(String(options.body));
			previewed.push(body.source);
			return Response.json({
				revision: 'reviewed',
				noWrite: true,
				additions: [],
				skipped: [],
				unchanged: [{ name: 'api', addresses: ['192.0.2.2'] }],
				changes: []
			});
		});
		vi.stubGlobal('fetch', fetch);
		const connected: ContainerData = {
			...container,
			networks: [{ name: sandbox.name, ip: '192.0.2.2', aliases: [] }]
		};
		const snapshot = writable(connected);
		const live = fromStore(snapshot);
		const target = document.createElement('div');
		document.body.append(target);
		targets.push(target);
		const actions = new NetworkActions(() => ({
			container: live.current,
			onRefresh: async () => {}
		}));
		mounted.push(
			mount(NetworkChips, {
				target,
				props: {
					get container() {
						return live.current;
					},
					actions
				}
			}) as unknown as ReturnType<typeof mount>
		);
		await page.getByRole('button', { name: /Network keflavik_oplan:/ }).click();
		await page.getByRole('menuitem', { name: 'Import hosts from Compose…' }).click();
		const picker = page.getByRole('combobox', { name: /Source container/ });
		await picker.selectOptions(first.id);
		await expect.element(page.getByText('No hosts changes to apply.')).toBeVisible();
		await page.getByText('Matching mappings (1)').click();
		const select = target.querySelector<HTMLSelectElement>('select');
		const details = target.querySelector<HTMLDetailsElement>('details');
		select?.focus();
		flushSync(() => snapshot.set(structuredClone(connected)));
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(target.querySelector('select')).toBe(select);
		expect(target.querySelector('details')).toBe(details);
		expect(details?.open).toBe(true);
		expect(document.activeElement).toBe(select);
		expect(previewed).toEqual([first.id]);
		await picker.selectOptions(second.id);
		await vi.waitFor(() => expect(previewed).toEqual([first.id, second.id]));
		await page.getByRole('button', { name: 'Check source again' }).click();
		await vi.waitFor(() => expect(previewed).toEqual([first.id, second.id, second.id]));
	});

	it('keeps the chosen source and button label through container polling', async () => {
		const source = {
			id: 'a'.repeat(64),
			network: sandbox.name,
			networkId: 'b'.repeat(64),
			project: 'fixture',
			service: 'api',
			name: 'fixture-api-1'
		};
		const fetch = vi.fn(async () => Response.json({ sources: [source] }));
		vi.stubGlobal('fetch', fetch);
		const snapshot = writable(container);
		drawer({ network: sandbox.name, liveContainer: fromStore(snapshot) });
		const picker = page.getByRole('combobox', { name: 'Import hosts from Compose' });
		await picker.selectOptions(source.id);
		await expect.element(picker).toHaveValue(source.id);

		for (let poll = 0; poll < 3; poll++) {
			flushSync(() => snapshot.set(structuredClone(container)));
			await expect.element(picker).toBeEnabled();
			await expect.element(picker).toHaveValue(source.id);
			await expect
				.element(page.getByRole('button', { name: 'Connect and review hosts' }))
				.toBeVisible();
		}
		expect(fetch).toHaveBeenCalledOnce();
	});

	it('does not clear or refetch the Hosts badge on an unchanged poll', async () => {
		const connected: ContainerData = {
			...container,
			networks: [{ name: sandbox.name, ip: '192.0.2.2', aliases: [] }]
		};
		const snapshot = writable(connected);
		const live = fromStore(snapshot);
		const fetch = vi.fn(async () =>
			Response.json({ active: true, activeNetwork: sandbox.name, sources: [] })
		);
		vi.stubGlobal('fetch', fetch);
		const target = document.createElement('div');
		document.body.append(target);
		targets.push(target);
		const actions = new NetworkActions(() => ({
			container: live.current,
			onRefresh: async () => {}
		}));
		mounted.push(
			mount(NetworkChips, {
				target,
				props: {
					get container() {
						return live.current;
					},
					actions
				}
			}) as unknown as ReturnType<typeof mount>
		);
		await expect.element(page.getByText('Hosts', { exact: true })).toBeVisible();

		flushSync(() => snapshot.set(structuredClone(connected)));
		expect(target.textContent).toContain('Hosts');
		expect(fetch).toHaveBeenCalledOnce();
	});

	it('says so when no user-defined network exists', async () => {
		drawer({ networks: [] });
		await expect.element(page.getByText(/No user-defined networks found/).first()).toBeVisible();
	});
});

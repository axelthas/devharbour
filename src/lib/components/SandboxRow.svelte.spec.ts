/** Browser regressions for the Docker Services row: one line, Add to dock, and details. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import SandboxRow from './SandboxRow.svelte';
import type { ContainerData, PublishedPortBinding } from '$lib/types';

/** Docker reports each wildcard port twice: once for IPv4 and once for IPv6. */
function wildcard(containerPort: string, hostPort: string): PublishedPortBinding[] {
	return [
		{ containerPort, hostPort, hostIp: '0.0.0.0', protocol: 'tcp' },
		{ containerPort, hostPort, hostIp: '::', protocol: 'tcp' }
	];
}

const sandbox: ContainerData = {
	id: 'cccccccccccc',
	name: '/polaris-qkt-fdp-b',
	projectName: 'polaris-qkt-fdp-b',
	state: 'running',
	isDevcontainer: false,
	image: 'registry.tern.is/polaris/fdp:qkt-4.2',
	ports: { '5904': '32000', '6904': '32001' },
	portBindings: [...wildcard('5904', '32000'), ...wildcard('6904', '32001')],
	networks: [{ name: 'polaris-qkt_polaris-net', ip: '172.26.0.12', aliases: ['fdp-b'] }]
};
/** 6904 is a web port by default; 5904 (raw VNC) is not. */
const servicePorts = { '6904': 'http' } as const;
const mounted: ReturnType<typeof mount>[] = [];
const targets: HTMLElement[] = [];

/** Mount one row in a test-owned root. */
function row(container: ContainerData, extra: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	targets.push(target);
	const onRefresh = vi.fn(async () => {});
	mounted.push(
		mount(SandboxRow, {
			target,
			props: {
				container,
				vscodeSshHost: '',
				servicePorts,
				onRefresh,
				...extra
			}
		})
	);
	return { onRefresh };
}

/** Tear down timers without issuing container actions. */
afterEach(async () => {
	for (const component of mounted.splice(0)) await unmount(component);
	for (const target of targets.splice(0)) target.remove();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('Docker Services row', () => {
	it('shows the container controls in the line, without menus or rebuild', async () => {
		const onConnectNetwork = vi.fn();
		row(sandbox, { onConnectNetwork });
		await expect
			.element(page.getByRole('link', { name: 'Open polaris-qkt-fdp-b in VS Code' }))
			.toHaveAttribute(
				'href',
				expect.stringMatching(/^vscode:\/\/vscode-remote\/attached-container\+/)
			);
		await expect.element(page.getByRole('button', { name: /Restart/ })).toBeVisible();
		await expect.element(page.getByRole('button', { name: /Stop/ })).toBeVisible();
		await page.getByRole('button', { name: /network/i }).click();
		expect(onConnectNetwork).toHaveBeenCalledWith(sandbox);
		expect(document.body.textContent).not.toContain('Rebuild');
		for (const name of ['Services: polaris-qkt-fdp-b', 'Open with: polaris-qkt-fdp-b'])
			expect(document.querySelector(`[aria-label="${name}"]`)).toBeNull();
		// The image moves to the details and the name tooltip.
		expect(document.body.textContent).not.toContain('registry.tern.is/polaris/fdp:qkt-4.2');
	});

	it('lists each port on one line with local http and https links', async () => {
		row(sandbox);
		expect(document.querySelector('[aria-label="Ports"]')).toBeNull();
		await page.getByRole('button', { name: 'Details: polaris-qkt-fdp-b' }).click();
		const ports = page.getByRole('list', { name: 'Ports' });
		await expect.element(ports).toBeVisible();
		// The IPv4 and IPv6 bindings of one port fold into one line; there is no second list.
		expect(ports.element().querySelectorAll('li')).toHaveLength(2);
		expect(document.querySelector('[aria-label="Published bindings"]')).toBeNull();
		const http = page.getByRole('link', { name: 'Open NoVNC over HTTP on this host' });
		await expect.element(http).toHaveAttribute('target', '_blank');
		expect(http.element().getAttribute('href')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
		const https = page.getByRole('link', { name: 'Open NoVNC over HTTPS on this host' });
		expect(https.element().getAttribute('href')).toMatch(/^https:\/\/127\.0\.0\.1:\d+\//);
		await expect.element(page.getByText('registry.tern.is/polaris/fdp:qkt-4.2')).toBeVisible();
	});

	it('adds the container to the dock and refreshes', async () => {
		const fetch = vi.fn(async () => Response.json({ promoted: true }));
		vi.stubGlobal('fetch', fetch);
		const { onRefresh } = row(sandbox);
		const toggle = page.getByRole('button', { name: 'Add to dock' });
		await expect.element(toggle).toHaveAttribute('aria-pressed', 'false');
		await toggle.click();
		expect(fetch).toHaveBeenCalledWith('/api/containers/cccccccccccc/dock', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ promoted: true })
		});
		await expect.poll(() => onRefresh.mock.calls.length).toBe(1);
	});

	it('removes a container from the dock and shows its ports as apps', async () => {
		const fetch = vi.fn(async (...args: unknown[]) => Response.json({ promoted: false, args }));
		vi.stubGlobal('fetch', fetch);
		row({ ...sandbox, isPromoted: true, serviceDockRefs: { '6904': 'a'.repeat(64) } });
		await page.getByRole('button', { name: 'Details: polaris-qkt-fdp-b' }).click();
		await expect.element(page.getByRole('button', { name: /^Configure / })).toBeVisible();
		const toggle = page.getByRole('button', { name: 'In dock' });
		await expect.element(toggle).toHaveAttribute('aria-pressed', 'true');
		await toggle.click();
		const init = fetch.mock.calls[0][1] as RequestInit;
		expect(JSON.parse(String(init.body))).toEqual({ promoted: false });
	});

	it('labels all-interface exposure on a standalone row', async () => {
		row(sandbox, { standalone: true });
		await expect.element(page.getByText('All interfaces', { exact: true })).toBeVisible();
	});

	it('offers Start when the container is stopped', async () => {
		row({ ...sandbox, state: 'exited' });
		await expect.element(page.getByRole('button', { name: /Start/ })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Add to dock' })).toBeVisible();
	});
});

/** Browser regressions for the devcontainer row: visible container controls, details, and networks. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import DevcontainerRow from './DevcontainerRow.svelte';
import type { ContainerData } from '$lib/types';
import { buildContainerVscodeUri } from '$lib/vscode';

const running: ContainerData = {
	id: 'bbbbbbbbbbbb',
	name: '/relaxed_fixture',
	projectName: 'fixture',
	state: 'running',
	isDevcontainer: true,
	image: 'fixture',
	ports: { '3000': '43000', '6904': '46904' },
	localWorkspacePath: '/workspaces/task/fixture',
	devcontainerConfigFile: '/workspaces/task/fixture/.devcontainer/devcontainer.json',
	containerWorkspaceFolder: '/workspaces/fixture',
	remoteUser: 'vscode',
	remoteUserSource: 'remoteUser',
	networks: [{ name: 'bridge', ip: '172.17.0.4', aliases: [] }]
};
/** The same container, connected to a sandbox network as a stand-in. */
const standingIn: ContainerData = {
	...running,
	networks: [
		{ name: 'bridge', ip: '172.17.0.4', aliases: [] },
		{ name: 'keflavik_oplan', ip: '192.168.103.101', aliases: ['twr-fdd-1-sup'] }
	]
};
/** Prefix of every container command: the remote user, the workspace folder, the name. */
const EXEC_PREFIX = "docker exec -it -u 'vscode' -w '/workspaces/fixture' 'relaxed_fixture'";
const mounted: ReturnType<typeof mount>[] = [];
const targets: HTMLElement[] = [];

/** Mount one row in a test-owned root. */
function row(container: ContainerData) {
	const target = document.createElement('div');
	document.body.append(target);
	targets.push(target);
	const onOpenTerminal = vi.fn();
	const onRefresh = vi.fn(async () => {});
	const onConnectNetwork = vi.fn();
	mounted.push(
		mount(DevcontainerRow, {
			target,
			props: { container, onRefresh, onOpenTerminal, onConnectNetwork }
		})
	);
	return { onOpenTerminal, onRefresh, onConnectNetwork };
}

/** Tear down viewers and timers without issuing container actions. */
afterEach(async () => {
	for (const component of mounted.splice(0)) await unmount(component);
	for (const target of targets.splice(0)) target.remove();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('Devcontainer row', () => {
	it('shows the container controls as visible buttons, not as menus', async () => {
		row(running);
		// The same link as Open with > VS Code: the project inside the devcontainer.
		const vscode = page.getByRole('link', { name: 'Open fixture in VS Code' });
		await expect.element(vscode).toBeVisible();
		await expect.element(vscode).toHaveAttribute('href', buildContainerVscodeUri(running, ''));
		await expect
			.element(vscode)
			.toHaveAttribute('href', expect.stringMatching(/^vscode:\/\/vscode-remote\/dev-container\+/));
		for (const name of [
			'Restart',
			'Stop',
			'Rebuild and restart fixture',
			'Connect fixture to network',
			'Delete fixture'
		])
			await expect.element(page.getByRole('button', { name, exact: true })).toBeEnabled();
		for (const name of ['Services: fixture', 'Open with: fixture', 'Container actions: fixture'])
			await expect.element(page.getByRole('button', { name })).not.toBeInTheDocument();
	});

	it('uploads a dropped file into the running row without a Brain grant', async () => {
		const send = vi.fn();
		const open = vi.fn();
		class UploadRequest {
			upload = {};
			status = 201;
			response = { path: '/home/vscode/.devharbour/inbox/day/fixture.bin', name: 'fixture.bin' };
			onload?: () => void;
			open = open;
			setRequestHeader() {}
			send(file: File) {
				send(file);
				this.onload?.();
			}
		}
		vi.stubGlobal('XMLHttpRequest', UploadRequest);
		row(running);
		await expect
			.element(page.getByRole('button', { name: 'Upload files to fixture' }))
			.toBeVisible();
		const dropped = new DataTransfer();
		const file = new File([new Uint8Array([0, 255])], 'fixture.bin');
		dropped.items.add(file);
		document
			.querySelector(`[data-container-id="${running.id}"]`)
			?.dispatchEvent(
				new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dropped })
			);
		expect(open).toHaveBeenCalledWith('POST', `/api/containers/${running.id}/uploads`);
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ name: file.name, size: file.size })
		);
		await page.getByText('Inbox · 1').click();
		await expect
			.element(page.getByText('/home/vscode/.devharbour/inbox/day/fixture.bin'))
			.toBeVisible();
	});

	it('shows the remote user, the port mapping, and the commands in the details', async () => {
		row(running);
		await page.getByRole('button', { name: 'Details: fixture' }).click();
		await expect.element(page.getByText('vscode', { exact: true })).toBeVisible();
		const ports = page.getByRole('list', { name: 'Ports' });
		await expect.element(ports).toHaveTextContent('3000 → 43000');
		await expect.element(ports).toHaveTextContent('6904 → 46904');
		await expect.element(page.getByText(`${EXEC_PREFIX} zsh -l`)).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Copy OpenCode TUI command' }))
			.toBeVisible();
	});

	it('configures an app from its port in the details', async () => {
		row({ ...running, serviceDockRefs: { '3000': 'ref-3000' } });
		await page.getByRole('button', { name: 'Details: fixture' }).click();
		await expect.element(page.getByRole('button', { name: /^Configure / }).first()).toBeVisible();
	});

	it('copies the terminal command from the details', async () => {
		const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
		row(running);
		await page.getByRole('button', { name: 'Details: fixture' }).click();
		await page.getByRole('button', { name: 'Copy Terminal command' }).click();
		expect(writeText).toHaveBeenCalledWith(`${EXEC_PREFIX} zsh -l`);
	});

	it('explains why container commands are unavailable when the remote user cannot be used', async () => {
		const remoteUserError =
			'remoteUser "${localEnv:USER}" in the devcontainer metadata is not a plain user name';
		const { onOpenTerminal } = row({
			...running,
			remoteUser: undefined,
			remoteUserSource: undefined,
			remoteUserError
		});
		await page.getByRole('button', { name: 'Details: fixture' }).click();
		await expect.element(page.getByText(remoteUserError, { exact: true })).toBeVisible();
		await expect.element(page.getByText(`Unavailable: ${remoteUserError}`).first()).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Copy Terminal command' }))
			.not.toBeInTheDocument();
		expect(onOpenTerminal).not.toHaveBeenCalled();
	});

	it('offers Start and opens the host folder in VS Code when the container is stopped', async () => {
		row({ ...running, state: 'exited' });
		await expect.element(page.getByRole('button', { name: 'Start', exact: true })).toBeEnabled();
		await expect
			.element(page.getByRole('button', { name: 'Upload files to fixture' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('link', { name: 'Open fixture in VS Code' }))
			.toHaveAttribute('href', 'vscode://file/workspaces/task/fixture?windowId=_blank');
		await expect
			.element(page.getByRole('button', { name: 'Stop', exact: true }))
			.not.toBeInTheDocument();
	});

	it('asks before deleting and sends no request when cancelled', async () => {
		const confirm = vi.fn(() => false);
		const fetch = vi.fn();
		vi.stubGlobal('confirm', confirm);
		vi.stubGlobal('fetch', fetch);
		row(running);
		await page.getByRole('button', { name: 'Delete fixture' }).click();
		expect(confirm).toHaveBeenCalledOnce();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('shows progress while a lifecycle action runs', async () => {
		let finish: (response: Response) => void = () => {};
		vi.stubGlobal(
			'fetch',
			vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)))
		);
		row(running);
		await page.getByRole('button', { name: 'Stop', exact: true }).click();
		await expect.element(page.getByRole('status')).toHaveTextContent('Stopping');
		finish(Response.json({ success: true }));
		await expect.element(page.getByRole('status')).not.toBeInTheDocument();
	});

	it('shows each network connection as a chip and lists every network in the details', async () => {
		row(standingIn);
		await expect
			.element(page.getByRole('button', { name: 'Network keflavik_oplan: fixture' }))
			.toHaveTextContent(/keflavik_oplan\s*as twr-fdd-1-sup\s*\.101/);
		await page.getByRole('button', { name: 'Details: fixture' }).click();
		const networks = page.getByRole('list', { name: 'Networks' });
		await expect.element(networks).toHaveTextContent(/bridge\s*172\.17\.0\.4/);
		await expect.element(networks).toHaveTextContent(/keflavik_oplan\s*192\.168\.103\.101/);
		await expect.element(networks).toHaveTextContent(/alias\s*twr-fdd-1-sup/);
	});

	it('opens the network drawer from the details and from the visible network control', async () => {
		const { onConnectNetwork } = row(running);
		await page.getByRole('button', { name: 'Details: fixture' }).click();
		await page.getByRole('button', { name: 'Connect…' }).click();
		expect(onConnectNetwork).toHaveBeenLastCalledWith(expect.objectContaining({ id: running.id }));
		await page.getByRole('button', { name: 'Connect fixture to network' }).click();
		expect(onConnectNetwork).toHaveBeenCalledTimes(2);
	});

	it('suggests the network that devcontainer.json declares', async () => {
		const { onConnectNetwork } = row({
			...running,
			networkPresets: [{ network: 'keflavik_oplan', seats: [] }]
		});
		await page.getByRole('button', { name: 'Join keflavik_oplan' }).click();
		expect(onConnectNetwork).toHaveBeenCalledWith(
			expect.objectContaining({ id: running.id }),
			'keflavik_oplan'
		);
	});

	it('asks before it disconnects a network and does not send a disconnect request when cancelled', async () => {
		const confirm = vi.fn(() => false);
		const fetch = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>(async () =>
			Response.json({ sources: [] })
		);
		vi.stubGlobal('confirm', confirm);
		vi.stubGlobal('fetch', fetch);
		row(standingIn);
		await page.getByRole('button', { name: 'Network keflavik_oplan: fixture' }).click();
		await page.getByRole('menuitem', { name: 'Disconnect from keflavik_oplan' }).click();
		expect(confirm).toHaveBeenCalledWith(
			expect.stringContaining('docker network disconnect keflavik_oplan relaxed_fixture')
		);
		// Opening the network menu can load Compose hosts. Cancelling must not write anything.
		expect(
			fetch.mock.calls.filter(
				([url, options]) =>
					url !== `/api/containers/${standingIn.id}/compose-hosts` ||
					(options?.method ?? 'GET') !== 'GET'
			)
		).toEqual([]);
	});

	it('disconnects after confirmation and refreshes the row', async () => {
		vi.stubGlobal(
			'confirm',
			vi.fn(() => true)
		);
		const fetch = vi.fn(async () => Response.json({ steps: [], networks: running.networks }));
		vi.stubGlobal('fetch', fetch);
		const { onRefresh } = row(standingIn);
		await page.getByRole('button', { name: 'Network keflavik_oplan: fixture' }).click();
		await page.getByRole('menuitem', { name: 'Disconnect from keflavik_oplan' }).click();
		await vi.waitFor(() => expect(onRefresh).toHaveBeenCalled());
		expect(fetch).toHaveBeenCalledWith(
			'/api/containers/bbbbbbbbbbbb/networks/keflavik_oplan',
			expect.objectContaining({ method: 'DELETE' })
		);
	});
});

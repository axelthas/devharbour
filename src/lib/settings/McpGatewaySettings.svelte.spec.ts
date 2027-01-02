/** Browser regressions for the MCP gateway tool picker and connection removal. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import McpGatewaySettings from './McpGatewaySettings.svelte';
import type { GatewayConnection, GatewaySettingsView } from './mcpGateway';

const tools = Array.from({ length: 12 }, (_, index) =>
	index < 4 ? `job_${index}` : `build_${String(index).padStart(2, '0')}`
);
const mounted: ReturnType<typeof mount>[] = [];
const targets: HTMLElement[] = [];

/** Serve one gateway view and record every request the component sends. */
function gateway() {
	const connections: GatewayConnection[] = [
		{ id: 'jenkins', enabled: true, audiences: ['local'], allowed: ['job_0'] },
		{ id: 'other', enabled: false, audiences: [], allowed: [] }
	];
	const view: GatewaySettingsView = { connections, revision: 'r1', editable: true };
	const patches: Record<string, unknown>[] = [];
	const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
		const method = init?.method ?? 'GET';
		if (method === 'GET') return Response.json(view);
		if (method === 'POST') return Response.json({ tools });
		const body = JSON.parse(String(init?.body));
		patches.push(body);
		const rows =
			body.action === 'remove'
				? connections.filter((row) => row.id !== body.id)
				: connections.map((row) => (row.id === body.id ? { ...row, ...body } : row));
		return Response.json({ ...view, connections: rows, revision: 'r2' });
	});
	vi.stubGlobal('fetch', fetch);
	return patches;
}

/** Mount the component in a test-owned root. */
function render() {
	const target = document.createElement('div');
	document.body.append(target);
	targets.push(target);
	mounted.push(mount(McpGatewaySettings, { target }));
}

/** Open the tool sheet for the first connection and wait for discovery. */
async function openTools() {
	await page.getByRole('button', { name: 'Manage tools for jenkins' }).click();
	await expect.element(page.getByRole('checkbox', { name: 'build_11' })).toBeInTheDocument();
}

afterEach(async () => {
	for (const component of mounted.splice(0)) await unmount(component);
	for (const element of targets.splice(0)) element.remove();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('MCP gateway tool picker', () => {
	it('bulk-selects only filtered matches and applies exactly that list', async () => {
		const patches = gateway();
		render();
		await openTools();
		await page.getByRole('searchbox', { name: 'Filter tools' }).fill('job');
		await expect.element(page.getByRole('checkbox', { name: 'build_11' })).not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Select 4 matches' }).click();
		await page.getByRole('searchbox', { name: 'Filter tools' }).fill('');
		await expect.element(page.getByRole('button', { name: 'Select all 12' })).toBeEnabled();
		await expect.element(page.getByText('of 12 selected · 3 added')).toBeInTheDocument();
		await expect.element(page.getByRole('checkbox', { name: 'build_11' })).not.toBeChecked();
		await page.getByRole('button', { name: 'Apply changes' }).click();
		await expect.element(page.getByText('jenkins updated.', { exact: false })).toBeVisible();
		expect(patches).toEqual([
			{
				id: 'jenkins',
				enabled: true,
				audiences: ['local'],
				allowed: ['job_0', 'job_1', 'job_2', 'job_3'],
				revision: 'r1',
				confirmRemote: false
			}
		]);
	});

	it('clears every tool and reviews new remote exposure before applying', async () => {
		const patches = gateway();
		render();
		await openTools();
		await page.getByRole('button', { name: 'Clear selection' }).click();
		await expect.element(page.getByText('of 12 selected · 1 removed')).toBeInTheDocument();
		await page.getByRole('checkbox', { name: 'job_2' }).click();
		await page.getByRole('checkbox', { name: 'Remote MCP' }).click();
		await page.getByRole('button', { name: 'Apply changes' }).click();
		await expect
			.element(page.getByRole('heading', { name: 'Review remote exposure' }))
			.toBeVisible();
		await expect.element(page.getByText('jenkins__job_2')).toBeVisible();
		expect(patches).toEqual([]);
		await page.getByRole('button', { name: 'Confirm and apply' }).click();
		await expect.element(page.getByText('jenkins updated.', { exact: false })).toBeVisible();
		expect(patches).toMatchObject([
			{ allowed: ['job_2'], audiences: ['local', 'remote'], confirmRemote: true }
		]);
	});
});

describe('MCP gateway connection removal', () => {
	it('sends nothing on cancel and removes the connection after confirmation', async () => {
		const patches = gateway();
		render();
		const more = page.getByRole('button', { name: 'More actions for jenkins' });
		await more.click();
		await page.getByRole('menuitem', { name: 'Remove connection' }).click();
		await expect
			.element(page.getByText('Agents lose its 1 approved tool immediately.', { exact: false }))
			.toBeVisible();
		await page.getByRole('button', { name: 'Cancel' }).click();
		expect(patches).toEqual([]);
		await more.click();
		await page.getByRole('menuitem', { name: 'Remove connection' }).click();
		await page.getByRole('button', { name: 'Remove connection' }).click();
		await expect.element(page.getByText('jenkins removed.', { exact: false })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Manage tools for jenkins' }))
			.not.toBeInTheDocument();
		expect(patches).toEqual([{ action: 'remove', id: 'jenkins', revision: 'r1' }]);
	});
});

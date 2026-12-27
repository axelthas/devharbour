import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { BrainAuditEntry, BrainStatus } from '$lib/brainTypes';
import BrainToolHistory from './BrainToolHistory.svelte';

const base: BrainAuditEntry = {
	at: '2026-12-23T12:00:00Z',
	tool: 'read_browser_page',
	detail: '',
	outcome: 'ok',
	target: 'Workspace browser'
};
const status: BrainStatus = {
	enabled: true,
	grants: [],
	executions: [],
	audit: [
		{
			...base,
			callId: 'c1',
			goal: 'Find the size setting.',
			work: {
				id: 's1',
				agent: 'ClickUp Brain',
				sessionName: 'Review',
				goal: 'Check the size picker.'
			}
		},
		{
			...base,
			callId: 'c2',
			tool: 'capture_screenshot',
			outcome: 'denied',
			work: { id: 's2', agent: 'OpenCode', sessionName: 'Review', goal: 'Capture an example.' }
		}
	]
};

describe('Brain tool history', () => {
	it('groups by reported work ID, then by target, and keeps read failures visible', async () => {
		render(BrainToolHistory, { status, onOpen: vi.fn() });
		await expect.element(page.getByRole('heading', { name: 'ClickUp Brain' })).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'OpenCode' })).toBeVisible();
		await expect
			.element(page.getByText('Check the size picker.', { exact: false }).first())
			.toBeVisible();
		await expect.element(page.getByText('No call goal reported')).toBeVisible();
		await page.getByRole('button', { name: 'By target' }).click();
		await expect.element(page.getByRole('heading', { name: 'Workspace browser' })).toBeVisible();
		await page.getByRole('button', { name: 'Problems' }).click();
		await expect.element(page.getByText('Refused')).toBeVisible();
		await expect
			.element(page.getByText('Find the size setting.', { exact: true }))
			.not.toBeInTheDocument();
	});
});

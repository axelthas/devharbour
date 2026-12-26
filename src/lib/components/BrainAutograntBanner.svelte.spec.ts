import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { BrainAccess } from '$lib/brainAccess.svelte';
import type { BrainGrantView } from '$lib/brainTypes';
import BrainAutograntBanner from './BrainAutograntBanner.svelte';

const grant = (overrides: Partial<BrainGrantView>): BrainGrantView => ({
	id: 'g1',
	containerId: 'c1',
	containerName: 'keen_brattain',
	kind: 'devcontainer',
	startedAt: '2026-12-26T09:00:00Z',
	user: 'axel',
	userSource: 'remoteUser',
	exposure: [],
	createdAt: '2026-12-26T09:00:00Z',
	expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
	runningExecutions: 0,
	...overrides
});

/** A client state with a fixed status and no polling. */
function accessWith(autogrant: boolean, grants: BrainGrantView[]) {
	const access = new BrainAccess();
	access.status = { enabled: true, autogrant, grants, executions: [], audit: [] };
	return access;
}

describe('Autogrant banner', () => {
	it('lists only the automatic grants while Autogrant is on', async () => {
		render(BrainAutograntBanner, {
			access: accessWith(true, [
				grant({ automatic: true, intent: 'Build the branch' }),
				grant({ id: 'g2', containerId: 'c2', containerName: 'manual_box' })
			])
		});
		await expect.element(page.getByText('Autogrant is on', { exact: false })).toBeVisible();
		await expect.element(page.getByText('1 automatic grant now.')).toBeVisible();
		await expect.element(page.getByText('keen_brattain')).toBeVisible();
		await expect.element(page.getByText('Build the branch', { exact: false })).toBeVisible();
		await expect.element(page.getByText('manual_box')).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Revoke automatic grants' }))
			.toBeVisible();
	});

	it('renders nothing while Autogrant is off', async () => {
		render(BrainAutograntBanner, { access: accessWith(false, []) });
		await expect.element(page.getByTestId('brain-autogrant-banner')).not.toBeInTheDocument();
	});
});

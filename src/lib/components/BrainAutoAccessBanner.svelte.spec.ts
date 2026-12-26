import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { BrainAccess } from '$lib/brainAccess.svelte';
import type { BrainAutoAccessView, BrainGrantView } from '$lib/brainTypes';
import BrainAutoAccessBanner from './BrainAutoAccessBanner.svelte';

const hour = 3_600_000;
const entry = (overrides: Partial<BrainAutoAccessView>): BrainAutoAccessView => ({
	id: 'a_AAAAAAAAAAAAAAAA',
	containerId: 'aaaaaaaaaaaa',
	containerName: 'keen_brattain',
	kind: 'devcontainer',
	user: 'axel',
	exposure: [],
	createdAt: new Date(Date.now() - hour).toISOString(),
	expiresAt: new Date(Date.now() + 5 * hour).toISOString(),
	...overrides
});

/** A page instance with the given status, as after the first poll that follows login. */
function accessWith(autoAccess: BrainAutoAccessView[], grants: BrainGrantView[] = []) {
	const access = new BrainAccess();
	access.status = { enabled: true, grants, autoAccess, executions: [], audit: [] };
	return access;
}

describe('Automatic Brain access banner', () => {
	it('lists every automatically granted container with its state and reach', async () => {
		const grant = {
			id: 'g_1',
			intent: 'Build the branch',
			containerId: 'aaaaaaaaaaaa'
		} as BrainGrantView;
		render(BrainAutoAccessBanner, {
			access: accessWith(
				[
					entry({
						grantId: 'g_1',
						exposure: [{ level: 'danger', message: 'Container runtime socket mounted' }]
					}),
					entry({
						id: 'a_BBBBBBBBBBBBBBBB',
						containerName: 'polaris_dev',
						blocked: 'The container reaches more than the operator accepted.'
					})
				],
				[grant]
			)
		});
		await expect
			.element(page.getByText('Brain can grant itself access to 2 containers'))
			.toBeVisible();
		await expect.element(page.getByText('In use now: Build the branch')).toBeVisible();
		await expect.element(page.getByText('Host reach accepted')).toBeVisible();
		await expect.element(page.getByText('Needs a new review')).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Stop automatic access to polaris_dev' }))
			.toBeVisible();
	});

	it('stays hidden without automatic access', async () => {
		render(BrainAutoAccessBanner, { access: accessWith([]) });
		await expect.element(page.getByTestId('brain-auto-access-banner')).not.toBeInTheDocument();
	});
});

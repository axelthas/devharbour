import { describe, expect, it } from 'vitest';
import { installsVariant } from './artifactMarketplace';

describe('installed Marketplace variant', () => {
	it('matches an install of the project at any version', () => {
		const copy = { id: 'a', origin: { projectId: 7 } };
		expect(installsVariant(copy, 7)).toBe(true);
		expect(installsVariant(copy, 8)).toBe(false);
	});

	it('matches a copy that publishes to the project', () => {
		expect(installsVariant({ id: 'a', sourceLink: { projectId: 7 } }, 7)).toBe(true);
	});

	it('treats a fork as another variant', () => {
		const fork = {
			id: 'f',
			origin: { projectId: 7 },
			marketplace: { projectId: 9 },
			sourceLink: { projectId: 9 }
		};
		expect(installsVariant(fork, 7)).toBe(false);
		expect(installsVariant(fork, 9)).toBe(true);
	});
});

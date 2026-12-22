import { describe, expect, it } from 'vitest';
import { heldVersion } from './artifactMarketplace';

describe('held Marketplace version', () => {
	it('reports an unchanged installed release of the same project', () => {
		const copy = {
			id: 'a',
			commit: 'c1',
			origin: { projectId: 7 },
			installedRelease: { tag: 'v2', commit: 'c1' }
		};
		expect(heldVersion(copy, 7)).toBe('v2');
		expect(heldVersion(copy, 8)).toBeUndefined();
		expect(heldVersion({ ...copy, commit: 'c2' }, 7)).toBeUndefined();
	});

	it('reports a version saved from the copy to its source project', () => {
		const copy = {
			id: 'a',
			commit: 'w3',
			sourceLink: {
				projectId: 7,
				versions: {
					v2: { commit: 'm2', workingCommit: 'w2' },
					v3: { commit: 'm3', workingCommit: 'w3' }
				}
			}
		};
		expect(heldVersion(copy, 7)).toBe('v3');
	});
});

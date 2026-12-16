import { describe, expect, it } from 'vitest';
import { groupArtifactIds } from './artifactFamilies';

/** Make a GitLab project identity on a selected host. */
function link(projectId: number, forkOf?: number, host = 'gitlab.com') {
	return { projectId, forkOf, webUrl: `https://${host}/team/app-${projectId}` };
}

describe('installed artifact families', () => {
	it('groups original, fork and fork-of-fork by recorded project ancestry', () => {
		const groups = groupArtifactIds([
			{ id: 'original', marketplace: link(1) },
			{ id: 'fork', origin: link(2, 1) },
			{ id: 'fork-of-fork', origin: link(2, 1), marketplace: link(3, 2) }
		]);
		expect([...groups.values()]).toEqual([['original', 'fork', 'fork-of-fork']]);
	});
	it('does not merge independent apps or identical project IDs from different hosts', () => {
		const groups = groupArtifactIds([
			{ id: 'local-a' },
			{ id: 'local-b' },
			{ id: 'a', marketplace: link(5) },
			{ id: 'b', marketplace: link(5, undefined, 'forge.example.com') }
		]);
		expect([...groups.values()]).toEqual([['local-a'], ['local-b'], ['a'], ['b']]);
	});
});

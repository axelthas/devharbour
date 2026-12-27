import { describe, expect, it } from 'vitest';
import {
	artifactRunners,
	runnerFrameQuery,
	runnerWorkshopQuery,
	runningArtifacts,
	type RunnerSource
} from './runningArtifacts';

const one = '1'.repeat(40);
const two = '2'.repeat(40);
const three = '3'.repeat(40);

/** A web app summary with only the fields that decide its runners. */
function app(extra: Partial<RunnerSource> = {}): RunnerSource {
	return { id: 'a'.repeat(64), name: 'Flight Board', commit: two, runningCommits: [], ...extra };
}

describe('running artifacts', () => {
	it('lists versions from the newest tag down, then active branches by name', () => {
		const runners = artifactRunners(
			app({
				runningCommits: [one, two, three],
				installedVersions: { v1: one },
				sourceLink: { versions: { v2: { commit: 'f'.repeat(40), workingCommit: two } } },
				branches: [
					{ name: 'map', active: true },
					{ name: 'idle', active: false },
					{ name: 'alerts', active: true }
				]
			})
		);
		expect(runners.map((runner) => [runner.kind, runner.label, runner.viewed])).toEqual([
			['version', 'v2', true],
			['version', 'v1', false],
			['version', three.slice(0, 8), false],
			['branch', 'alerts', false],
			['branch', 'map', false]
		]);
	});

	it('uses the highest tag when two tags name one commit', () => {
		const [runner] = artifactRunners(
			app({ runningCommits: [two], installedVersions: { v2: two, v10: two, v9: two } })
		);
		expect(runner.tag).toBe('v10');
	});

	it('omits web apps without a runner and sorts the others by name', () => {
		const list = runningArtifacts([
			app({ id: 'c'.repeat(64), name: 'Stopped' }),
			app({ id: 'b'.repeat(64), name: 'SMC', runningCommits: [two] }),
			app({ branches: [{ name: 'map', active: true }] })
		]);
		expect(list.map((artifact) => artifact.name)).toEqual(['Flight Board', 'SMC']);
	});

	it('builds the frame and Artifacts queries of a runner', () => {
		expect(runnerFrameQuery({ kind: 'version', ref: one })).toBe(`commit=${one}`);
		expect(runnerFrameQuery({ kind: 'branch', ref: 'map' })).toBe('draft=1&branch=map');
		expect(runnerWorkshopQuery('x', { kind: 'version', ref: one })).toBe('app=x');
		expect(runnerWorkshopQuery('x', { kind: 'branch', ref: 'map' })).toBe(
			'app=x&working=1&branch=map'
		);
	});
});

import { describe, expect, it } from 'vitest';
import {
	parseEventLines,
	phaseLabel,
	reduceEvents,
	requiredByKept,
	suggestFolder,
	validFolderName,
	validRefName,
	type DbEvent
} from './guidedBootstrap';

const t = '2026-12-07T10:00:00+00:00';

describe('suggestFolder', () => {
	it('uses the default name when it is free', () => {
		expect(suggestFolder('git.polaris-ice', '26.0.65', () => false)).toBe('git.polaris-ice');
	});
	it('adds the version when the default folder exists', () => {
		const taken = new Set(['git.polaris-ice']);
		expect(suggestFolder('git.polaris-ice', '26.0.65', (n) => taken.has(n))).toBe(
			'git.polaris-ice.26.0.65'
		);
	});
	it('makes a branch name safe and adds a number when that also exists', () => {
		const taken = new Set(['git.x', 'git.x.releases-25.1']);
		expect(suggestFolder('git.x', 'releases/25.1', (n) => taken.has(n))).toBe(
			'git.x.releases-25.1-2'
		);
	});
});

describe('name checks', () => {
	it('accepts simple folder names only', () => {
		expect(validFolderName('git.polaris-ice.26.0.65')).toBe(true);
		for (const bad of ['', '.', '..', 'a/b', '../x', '-x', 'a..b', 'a b'])
			expect(validFolderName(bad), bad).toBe(false);
	});
	it('keeps option-like and odd refs off the command line', () => {
		for (const ok of ['', 'master', 'releases/25.1', '26.0.65'])
			expect(validRefName(ok), ok).toBe(true);
		for (const bad of ['-x', '--help', 'a..b', 'a b', 'a\nb', 'x/'])
			expect(validRefName(bad), bad).toBe(false);
	});
});

describe('phaseLabel', () => {
	it('names known phases and generates a label for new ones', () => {
		expect(phaseLabel('clone_projects')).toBe('Clone projects');
		expect(phaseLabel('build_images')).toBe('Build images');
	});
});

describe('requiredByKept', () => {
	it('reports an excluded feature that a kept feature needs', () => {
		const features = [
			{ name: 'a', description: '', depends_on: ['b'] },
			{ name: 'b', description: '', depends_on: ['c'] },
			{ name: 'c', description: '', depends_on: [] }
		];
		const needed = requiredByKept(features, new Set(['b', 'c']));
		expect(needed.get('b')).toEqual(['a']);
		expect(needed.get('c')).toEqual(['a']);
		expect(requiredByKept(features, new Set(['a'])).size).toBe(0);
	});
});

describe('parseEventLines and reduceEvents', () => {
	const lines = [
		{ event: 'started', time: t, plan_id: 'sha256:1', destination: '/w/x', phases: ['p1', 'p2'] },
		{ event: 'phase_started', time: t, phase: 'p1', index: 1, total: 2 },
		{ event: 'phase_finished', time: t, phase: 'p1' },
		{ event: 'phase_started', time: t, phase: 'p2', index: 2, total: 2 },
		{ event: 'project_clone', time: t, project: 'tern-map', index: 3, total: 8 }
	];
	const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n{"event":"phase_fin';

	it('skips an incomplete last line and reports the current phase and project', () => {
		const events = parseEventLines(text);
		expect(events).toHaveLength(5);
		const progress = reduceEvents(events);
		expect(progress).toMatchObject({
			state: 'running',
			phase: 'p2',
			phasesDone: ['p1'],
			project: { name: 'tern-map', index: 3, total: 8 }
		});
	});

	it('maps the final events to finished, failed, stale and cancelled', () => {
		const base = parseEventLines(text);
		const end = (e: DbEvent) => reduceEvents([...base, e]);
		expect(
			end({
				event: 'finished',
				time: t,
				status: 'succeeded',
				destination: '/w/x',
				metadata_file: ''
			}).state
		).toBe('finished');
		expect(
			end({ event: 'failed', time: t, phase: 'p2', error: { code: 'step_failed', message: 'x' } })
				.state
		).toBe('failed');
		expect(
			end({ event: 'failed', time: t, phase: null, error: { code: 'plan_stale', message: 'x' } })
				.state
		).toBe('stale');
		expect(
			end({ event: 'cancelled', time: t, phase: 'p2', removed_destination: false }).state
		).toBe('cancelled');
	});

	it('treats an exit without a final event as failed, or cancelled after Cancel', () => {
		const events = parseEventLines(text);
		expect(reduceEvents(events, { exitCode: 137, cancelRequested: false })).toMatchObject({
			state: 'failed',
			error: { code: 'no_final_event' }
		});
		expect(reduceEvents(events, { exitCode: 137, cancelRequested: true }).state).toBe('cancelled');
		expect(reduceEvents([], { exitCode: 3, cancelRequested: false }).state).toBe('stale');
	});
});

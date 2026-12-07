import { describe, expect, it } from 'vitest';
import {
	phaseStateOf,
	refChoices,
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

describe('refChoices', () => {
	const refs = {
		default_branch: 'main',
		release_branches: ['releases/25.1', 'releases/24.1'],
		tags: ['26.0.65', '26.0.64', '25.1.9'].map((name) => ({ name, date: null }))
	};

	it('lists the default branch with an empty value, then branches and tags', () => {
		const choices = refChoices(refs, '', 2);
		expect(choices.def).toEqual([{ value: '', name: 'main', kind: 'default' }]);
		expect(choices.release.map((c) => c.value)).toEqual(['releases/25.1', 'releases/24.1']);
		expect(choices.tags.map((c) => c.value)).toEqual(['26.0.65', '26.0.64']);
		expect(choices.hiddenTags).toBe(1);
		expect(choices.custom).toEqual([]);
	});

	it('matches every word and offers a typed name that is not listed', () => {
		const choices = refChoices(refs, '26 64', 60);
		expect(choices.tags.map((c) => c.value)).toEqual(['26.0.64']);
		expect(choices.def).toEqual([]);
		expect(refChoices(refs, 'feature/x', 60).custom).toEqual([
			{ value: 'feature/x', name: 'feature/x', kind: 'custom' }
		]);
		expect(refChoices(refs, '26.0.65', 60).custom).toEqual([]);
		expect(refChoices(refs, '-bad', 60).custom).toEqual([]);
	});
});

describe('phaseStateOf', () => {
	const at = (state: 'running' | 'finished' | 'failed' | 'cancelled') => ({
		state,
		phase: 'clone_projects',
		phasesDone: ['prepare_configuration']
	});

	it('marks the phases of a running, failed, cancelled and finished run', () => {
		expect(phaseStateOf(at('running'), 'prepare_configuration')).toBe('done');
		expect(phaseStateOf(at('running'), 'clone_projects')).toBe('now');
		expect(phaseStateOf(at('running'), 'write_version_files')).toBe('todo');
		expect(phaseStateOf(at('failed'), 'clone_projects')).toBe('bad');
		expect(phaseStateOf(at('cancelled'), 'clone_projects')).toBe('cut');
		expect(phaseStateOf(at('finished'), 'write_version_files')).toBe('done');
	});
});

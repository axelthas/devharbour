import { describe, expect, it } from 'vitest';
import { versionMenuRows } from './artifactFamilies';

const install = (id: string, versions: [string, boolean, boolean][], name = 'Original') => ({
	entry: { id },
	name,
	owner: 'axel',
	fallback: `${name} · axel · Stopped`,
	versions: versions.map(([tag, running, viewed]) => ({ tag, running, viewed }))
});

describe('versionMenuRows', () => {
	it('lists each version of one project once, across several installs', () => {
		const rows = versionMenuRows(
			[
				install('a', [
					['v2', true, true],
					['v1', true, false]
				]),
				install('b', [
					['v2', false, true],
					['v1', false, false]
				]),
				install('c', [
					['v2', true, false],
					['v1', false, true]
				])
			],
			'a'
		);
		expect(rows.map((row) => row.label)).toEqual(['v2 · Running', 'v1 · Running']);
		expect(rows.map((row) => row.entry.id)).toEqual(['a', 'a']);
		expect(rows.map((row) => row.current)).toEqual([true, false]);
		expect(rows.map((row) => row.post)).toEqual([false, true]);
	});

	it('acts on an install that runs the version when the selected install does not', () => {
		const rows = versionMenuRows(
			[
				install('a', [['v1', false, true]]),
				install('b', [
					['v2', true, true],
					['v1', false, false]
				])
			],
			'a'
		);
		expect(rows.map((row) => [row.label, row.entry.id])).toEqual([
			['v2 · Running', 'b'],
			['v1 · Stopped', 'a']
		]);
	});

	it('names the project only when the card holds more than one project', () => {
		const rows = versionMenuRows(
			[install('a', [['v1', false, true]]), install('f', [['v1', true, true]], 'my-fork')],
			'f'
		);
		expect(rows.map((row) => row.label)).toEqual([
			'Original v1 · axel · Stopped',
			'my-fork v1 · axel · Running'
		]);
	});
});

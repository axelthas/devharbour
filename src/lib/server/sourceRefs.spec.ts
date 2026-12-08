import { describe, expect, it } from 'vitest';
import { isSafeRef, parseLsRemote } from './sourceRefs';

describe('source refs', () => {
	it('lists main first, newer tags first, and drops unsafe names', () => {
		const output = [
			'a\trefs/heads/feat/embedded-editor',
			'b\trefs/heads/main',
			'c\trefs/heads/--upload-pack=x',
			'd\trefs/tags/v0.9.0',
			'e\trefs/tags/v0.10.0',
			'f\trefs/pull/1/head',
			'g\trefs/heads/a..b',
			''
		].join('\n');
		expect(parseLsRemote(output)).toEqual({
			branches: ['main', 'feat/embedded-editor'],
			tags: ['v0.10.0', 'v0.9.0']
		});
	});

	it('accepts branches, tags and commits and rejects options and expressions', () => {
		for (const name of ['main', 'feat/x-1', 'v1.2.3', 'a'.repeat(40)])
			expect(isSafeRef(name)).toBe(true);
		for (const name of ['', '-x', 'a..b', 'a b', 'a~1', 'a^', 'a:b'])
			expect(isSafeRef(name)).toBe(false);
	});
});

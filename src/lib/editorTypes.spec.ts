import { describe, expect, it } from 'vitest';
import { validEditorFolder } from './editorTypes';

describe('editor folder', () => {
	it('accepts plain absolute paths', () => {
		for (const path of ['/', '/workspaces/repo', '/home/axel/git.workspaces/a b/c-d_e'])
			expect(validEditorFolder(path)).toBe(true);
	});

	it('refuses relative paths, traversal, control characters and other types', () => {
		for (const path of [
			'',
			'repo',
			'/a/../b',
			'/a/./b',
			'/a\\b',
			'/a\nb',
			`/a${String.fromCharCode(0)}b`,
			`/a${String.fromCharCode(127)}b`,
			7,
			null
		])
			expect(validEditorFolder(path)).toBe(false);
		expect(validEditorFolder(`/${'a'.repeat(1024)}`)).toBe(false);
	});
});

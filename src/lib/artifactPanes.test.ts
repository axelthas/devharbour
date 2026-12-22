import { describe, expect, it } from 'vitest';
import { clampPaneWidth, readPaneWidths } from './artifactPanes.svelte';

describe('artifact pane widths', () => {
	it('keeps a width between the minimum and the available maximum', () => {
		expect(clampPaneWidth(100)).toBe(280);
		expect(clampPaneWidth(500)).toBe(500);
		expect(clampPaneWidth(900, 640)).toBe(640);
		expect(clampPaneWidth(900, 100)).toBe(280);
		expect(clampPaneWidth(Number.NaN)).toBe(384);
	});

	it('reads stored widths and ignores invalid values', () => {
		expect(readPaneWidths(null)).toEqual({ agent: 384, inspector: 384 });
		expect(readPaneWidths('{"agent":520,"inspector":"wide"}')).toEqual({
			agent: 520,
			inspector: 384
		});
		expect(readPaneWidths('not json')).toEqual({ agent: 384, inspector: 384 });
	});
});

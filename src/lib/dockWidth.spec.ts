import { describe, expect, it } from 'vitest';
import {
	clampDockWidth,
	DOCK_DEFAULT_WIDTH,
	DOCK_MAX_WIDTH,
	DOCK_MIN_WIDTH,
	readDockWidth
} from './dockWidth';

describe('dock width', () => {
	it('keeps the width inside the limits', () => {
		expect(clampDockWidth(10)).toBe(DOCK_MIN_WIDTH);
		expect(clampDockWidth(5000)).toBe(DOCK_MAX_WIDTH);
		expect(clampDockWidth(300.4)).toBe(300);
		expect(clampDockWidth(Number.NaN)).toBe(DOCK_DEFAULT_WIDTH);
	});

	it('reads the saved width or gives the default', () => {
		expect(readDockWidth({ getItem: () => null })).toBe(DOCK_DEFAULT_WIDTH);
		expect(readDockWidth({ getItem: () => '320' })).toBe(320);
		expect(readDockWidth({ getItem: () => 'wide' })).toBe(DOCK_DEFAULT_WIDTH);
	});
});

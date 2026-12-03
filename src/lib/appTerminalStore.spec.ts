import { describe, expect, it } from 'vitest';
import {
	APP_TERMINAL_PREFIX,
	appTerminalSessionIds,
	parseAppTerminal,
	readAppTerminal,
	retireAppTerminalSession,
	writeAppTerminal
} from './appTerminalStore';

/** A minimal in-memory Storage. */
function memoryStorage(): Storage {
	const values = new Map<string, string>();
	return {
		get length() {
			return values.size;
		},
		clear: () => values.clear(),
		getItem: (key) => values.get(key) ?? null,
		key: (index) => [...values.keys()][index] ?? null,
		removeItem: (key) => void values.delete(key),
		setItem: (key, value) => void values.set(key, String(value))
	};
}

describe('app terminal store', () => {
	it('reads an older entry that holds one session id', () => {
		expect(parseAppTerminal('abc')).toEqual({ tabs: ['abc'], active: 'abc' });
	});

	it('keeps the tab order and falls back to the first tab', () => {
		const storage = memoryStorage();
		writeAppTerminal(storage, 'c1:terminal', { tabs: ['a', 'b', 'a'], active: 'b' });
		expect(readAppTerminal(storage, 'c1:terminal')).toEqual({ tabs: ['a', 'b'], active: 'b' });
		storage.setItem(`${APP_TERMINAL_PREFIX}c2:terminal`, '{"tabs":["x"],"active":"gone"}');
		expect(readAppTerminal(storage, 'c2:terminal')).toEqual({ tabs: ['x'], active: 'x' });
	});

	it('removes the entry of an app without tabs and ignores damaged entries', () => {
		const storage = memoryStorage();
		writeAppTerminal(storage, 'c1:terminal', { tabs: ['a'], active: 'a' });
		writeAppTerminal(storage, 'c1:terminal', { tabs: [], active: '' });
		expect(storage.length).toBe(0);
		expect(parseAppTerminal('{not json')).toBeUndefined();
	});

	it('lists owned and retired sessions so the drawer can skip them', () => {
		const storage = memoryStorage();
		writeAppTerminal(storage, 'c1:terminal', { tabs: ['a', 'b'], active: 'a' });
		storage.setItem(`${APP_TERMINAL_PREFIX}c1:opencode`, 'legacy');
		retireAppTerminalSession(storage, 'old');
		retireAppTerminalSession(storage, 'old');
		storage.setItem('unrelated', 'z');
		expect([...appTerminalSessionIds(storage)].sort()).toEqual(['a', 'b', 'legacy', 'old']);
	});
});

/**
 * Browser-session storage for the Terminal and OpenCode TUI apps of each devcontainer.
 *
 * One entry per app holds the session id of every tab and the active tab, so a reload
 * attaches to the same processes. A retired list holds sessions that an app replaced or
 * closed. The bottom terminal drawer reads both lists and never shows these sessions.
 */

/** Prefix of the entry of one app. The rest of the key is `<containerId>:<kind>`. */
export const APP_TERMINAL_PREFIX = 'devharbour-app-terminal:';
const RETIRED_KEY = 'devharbour-app-terminal-retired';
const MAX_RETIRED = 500;

/** The tabs of one app, in display order, and the tab that is shown. */
export interface AppTerminalState {
	tabs: string[];
	active: string;
}

/** Keep only non-empty strings, without duplicates, in their first order. */
function sessionIds(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))];
}

/** Parse one stored entry. An older entry holds a single session id as plain text. */
export function parseAppTerminal(raw: string | null): AppTerminalState | undefined {
	if (!raw) return undefined;
	if (!raw.startsWith('{')) return { tabs: [raw], active: raw };
	try {
		const value = JSON.parse(raw) as { tabs?: unknown; active?: unknown };
		const tabs = sessionIds(value.tabs);
		if (!tabs.length) return undefined;
		const active = typeof value.active === 'string' && tabs.includes(value.active);
		return { tabs, active: active ? (value.active as string) : tabs[0] };
	} catch {
		return undefined;
	}
}

/** Read the tabs of one app. */
export function readAppTerminal(storage: Storage, key: string): AppTerminalState | undefined {
	return parseAppTerminal(storage.getItem(APP_TERMINAL_PREFIX + key));
}

/** Save the tabs of one app. An app without tabs has no entry. */
export function writeAppTerminal(storage: Storage, key: string, state: AppTerminalState): void {
	const tabs = sessionIds(state.tabs);
	if (!tabs.length) {
		storage.removeItem(APP_TERMINAL_PREFIX + key);
		return;
	}
	const active = tabs.includes(state.active) ? state.active : tabs[0];
	storage.setItem(APP_TERMINAL_PREFIX + key, JSON.stringify({ tabs, active }));
}

/** Record a session that an app replaced or closed. The oldest records go first. */
export function retireAppTerminalSession(storage: Storage, id: string): void {
	const retired = readRetired(storage).filter((entry) => entry !== id);
	retired.push(id);
	storage.setItem(RETIRED_KEY, JSON.stringify(retired.slice(-MAX_RETIRED)));
}

/** Read the retired list. A damaged list counts as empty. */
function readRetired(storage: Storage): string[] {
	try {
		return sessionIds(JSON.parse(storage.getItem(RETIRED_KEY) ?? '[]'));
	} catch {
		return [];
	}
}

/** Every session that an app owns or owned in this browser session. */
export function appTerminalSessionIds(storage: Storage): Set<string> {
	const ids = new Set(readRetired(storage));
	for (let index = 0; index < storage.length; index++) {
		const key = storage.key(index);
		if (!key?.startsWith(APP_TERMINAL_PREFIX)) continue;
		for (const id of parseAppTerminal(storage.getItem(key))?.tabs ?? []) ids.add(id);
	}
	return ids;
}

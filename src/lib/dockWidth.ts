/** Width of the expanded app dock: limits, the default, and the saved choice. */
export const DOCK_WIDTH_KEY = 'devharbour-dock-width';
export const DOCK_MIN_WIDTH = 200;
export const DOCK_MAX_WIDTH = 560;
export const DOCK_DEFAULT_WIDTH = 256;

/** Keep a width inside the limits, in whole pixels. */
export function clampDockWidth(width: number): number {
	if (!Number.isFinite(width)) return DOCK_DEFAULT_WIDTH;
	return Math.round(Math.min(DOCK_MAX_WIDTH, Math.max(DOCK_MIN_WIDTH, width)));
}

/** Read the saved width. A missing or damaged value gives the default. */
export function readDockWidth(storage: Pick<Storage, 'getItem'>): number {
	const saved = storage.getItem(DOCK_WIDTH_KEY);
	return saved === null ? DOCK_DEFAULT_WIDTH : clampDockWidth(Number(saved));
}

/**
 * Widths of the artifact editor side panes. The operator drags a pane edge to set a width.
 * The widths are stored in the browser, so they stay after a reload.
 */
export type ArtifactPane = 'agent' | 'inspector';

export const PANE_MIN_WIDTH = 280;
export const PANE_DEFAULT_WIDTH = 384;
/** The preview keeps at least this width when a pane grows. */
export const PREVIEW_MIN_WIDTH = 320;
const STORAGE_KEY = 'devharbour.artifactPaneWidths';

/** Keep a width between the minimum and the available maximum. */
export function clampPaneWidth(width: number, max = Number.POSITIVE_INFINITY) {
	if (!Number.isFinite(width)) return PANE_DEFAULT_WIDTH;
	return Math.round(Math.max(PANE_MIN_WIDTH, Math.min(width, Math.max(PANE_MIN_WIDTH, max))));
}

/** Read the stored widths. Ignore missing and invalid values. */
export function readPaneWidths(stored: string | null): Record<ArtifactPane, number> {
	const widths = { agent: PANE_DEFAULT_WIDTH, inspector: PANE_DEFAULT_WIDTH };
	try {
		const value = JSON.parse(stored ?? '{}') as Partial<Record<ArtifactPane, unknown>>;
		for (const pane of ['agent', 'inspector'] as const)
			if (typeof value?.[pane] === 'number') widths[pane] = clampPaneWidth(value[pane]);
	} catch {
		// Keep the default widths.
	}
	return widths;
}

class ArtifactPaneWidths {
	widths = $state<Record<ArtifactPane, number>>(readPaneWidths(null));
	private loaded = false;

	/** Load the stored widths one time, in the browser. */
	load() {
		if (this.loaded || typeof localStorage === 'undefined') return;
		this.loaded = true;
		this.widths = readPaneWidths(localStorage.getItem(STORAGE_KEY));
	}

	/** Set the width of one pane and store it. */
	set(pane: ArtifactPane, width: number, max?: number) {
		this.widths[pane] = clampPaneWidth(width, max);
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(this.widths));
		} catch {
			// The width still applies until the page reloads.
		}
	}
}

export const artifactPanes = new ArtifactPaneWidths();

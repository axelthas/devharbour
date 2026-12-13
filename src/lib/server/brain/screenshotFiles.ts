/** Short-lived screenshot bytes scoped to the listener that accepted the MCP call. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { BrainAccessError, liveGrant } from './access.js';
import { brainState, type BrainGrant } from './state.js';
import { ScreenshotError } from '../vncScreenshot.js';

const TTL_MS = 120_000;
const PUBLIC_TTL_MS = 60_000;
const VIEW_TTL_MS = 300_000;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_FILES = 16;
const FILENAME = 'container-screenshot.jpg';
export const SCREENSHOT_FILE_ROUTE = /^\/mcp\/screenshot-files\/([a-f0-9]{48})$/;
export const PUBLIC_SCREENSHOT_ROUTE = /^\/mcp\/screenshot-download\/([a-f0-9]{48})$/;
export const publicScreenshotScope = new AsyncLocalStorage<{
	files: ScreenshotFiles;
	origin: string;
}>();
export const screenshotFileScope = new AsyncLocalStorage<ScreenshotFiles>();

type Entry = { image: Buffer; grant: BrainGrant; expires: number };

/** Check that this exact grant still permits releasing a screenshot. */
export function screenshotGrantIsCurrent(grant: BrainGrant, now = Date.now()): boolean {
	return (
		grant.allowScreenshot === true &&
		grant.expiresAt > now &&
		brainState.grants.get(grant.id) === grant
	);
}

export class ScreenshotFiles {
	private readonly dashboardView: boolean;
	private readonly publicDownload: boolean;

	constructor(dashboardView = false, publicDownload = false) {
		this.dashboardView = dashboardView;
		this.publicDownload = publicDownload;
	}

	private readonly entries = new Map<string, Entry>();

	/** Drop expired and revoked entries without reading Docker. */
	sweep(now = Date.now()): void {
		for (const [id, entry] of this.entries)
			if (entry.expires <= now || !screenshotGrantIsCurrent(entry.grant, now))
				this.entries.delete(id);
	}

	/** Keep this capture in memory and return connector-safe download metadata. */
	issue(grant: BrainGrant, image: Buffer, now = Date.now()) {
		this.sweep(now);
		if (!screenshotGrantIsCurrent(grant, now))
			throw new BrainAccessError('Screenshot access ended.', 410);
		if (image.length > MAX_FILE_BYTES)
			throw new ScreenshotError(
				'Screenshot exceeds the file size limit. Choose a lower quality.',
				502
			);
		let used = 0;
		for (const entry of this.entries.values()) used += entry.image.length;
		if (this.entries.size >= MAX_FILES || used + image.length > MAX_TOTAL_BYTES)
			throw new ScreenshotError('Screenshot transfers are busy. Try again shortly.', 429);
		const id = randomBytes(24).toString('hex');
		const expires = Math.min(
			now + (this.dashboardView ? VIEW_TTL_MS : this.publicDownload ? PUBLIC_TTL_MS : TTL_MS),
			grant.expiresAt
		);
		this.entries.set(id, { image, grant, expires });
		return {
			path: this.dashboardView
				? `/screenshots/${id}`
				: this.publicDownload
					? `/mcp/screenshot-download/${id}`
					: `/mcp/screenshot-files/${id}`,
			filename: FILENAME,
			mimeType: 'image/jpeg',
			sizeBytes: image.length,
			expiresAt: new Date(expires).toISOString()
		};
	}

	/** Revalidate the grant and run. Only connector downloads consume the reference. */
	async redeem(id: string): Promise<Buffer | undefined> {
		this.sweep();
		const entry = this.entries.get(id);
		if (!entry) return undefined;
		const grant = await liveGrant(entry.grant.id).catch(() => undefined);
		this.sweep();
		if (grant !== entry.grant || this.entries.get(id) !== entry) return undefined;
		if (!this.dashboardView) this.entries.delete(id);
		return entry.image;
	}

	/** Release all bytes when this listener closes. */
	clear(): void {
		this.entries.clear();
	}
}

// The dashboard and MCP listener run in separate bundles within one Node process.
const shared = globalThis as typeof globalThis & {
	__devharbourScreenshotViews?: ScreenshotFiles;
};
export const screenshotViews = (shared.__devharbourScreenshotViews ??= new ScreenshotFiles(true));

/** Use only the operator-configured dashboard origin, never the MCP host or request headers. */
export function screenshotDashboardOrigin(value = process.env.ORIGIN): string | undefined {
	if (!value) return undefined;
	try {
		const url = new URL(value);
		if (
			['http:', 'https:'].includes(url.protocol) &&
			!url.username &&
			!url.password &&
			url.pathname === '/' &&
			!url.search &&
			!url.hash
		)
			return url.origin;
	} catch {
		// The dashboard has no configured link origin.
	}
	return undefined;
}

/** Accept only the configured HTTPS MCP endpoint, not request headers or dashboard URLs. */
export function screenshotPublicOrigin(value: string | undefined): string | undefined {
	if (!value) return undefined;
	try {
		const url = new URL(value);
		if (
			url.protocol === 'https:' &&
			!url.username &&
			!url.password &&
			url.pathname === '/mcp' &&
			!url.search &&
			!url.hash
		)
			return url.origin;
	} catch {
		// Without an exact public MCP endpoint, public delivery is not available.
	}
	return undefined;
}

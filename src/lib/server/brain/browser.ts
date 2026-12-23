/**
 * Operator-granted headless browser sessions for Brain. The operator opens a session from the
 * signed-in dashboard. The server creates a dedicated dashboard session for it, so Brain never
 * receives the password or the cookie. Chromium runs in a separate process as an unprivileged
 * user and loads only the dashboard origin and the DevHarbour service origins next to it.
 *
 * The browser has no shell. Brain uses it through the display tools: screenshots, recordings
 * and, with the separate input permission, pointer and key actions and dashboard navigation.
 * Sessions live on globalThis, so both server bundles see the same browser.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { chown, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser, BrowserContext, ElementHandle, Page } from 'playwright';
import type { ScreenshotQuality } from '../../screenshotQuality.js';
import {
	checkBounds,
	DisplayInputError,
	type Crop,
	type DisplayAction,
	type Modifier,
	type PointerButton,
	summarizeActions
} from '../displayInput.js';
import {
	encodeFrame,
	ScreenshotError,
	type CapturedDisplay,
	type DisplayInputPlan,
	type Frame
} from '../vncScreenshot.js';

/** Placeholder container ID: one browser grant at a time, never a Docker container. */
export const BROWSER_TARGET_ID = 'devharbour-browser';
export const BROWSER_TARGET_NAME = 'DevHarbour browser';
/** Screen size when the grant names none; screenshots and recordings use the page size. */
export const BROWSER_VIEWPORT = { width: 1920, height: 1080 } as const;
// A variable specifier keeps the SvelteKit bundler from inlining the Playwright client.
const PLAYWRIGHT_MODULE = 'playwright';
const UNPRIVILEGED_ID = 65534;
const START_MS = 20_000;
const NAVIGATION_MS = 15_000;
const CAPTURE_MS = 10_000;
const STOP_MS = 3_000;
const PATH_LIMIT = 2048;
/** Pixels per scroll notch, close to one Chromium wheel click. */
const SCROLL_STEP = 100;
const DRAG_STEPS = 10;
const NAMED_KEYS: Record<string, string> = {
	return: 'Enter',
	enter: 'Enter',
	escape: 'Escape',
	tab: 'Tab',
	backspace: 'Backspace',
	delete: 'Delete',
	insert: 'Insert',
	home: 'Home',
	end: 'End',
	page_up: 'PageUp',
	page_down: 'PageDown',
	left: 'ArrowLeft',
	up: 'ArrowUp',
	right: 'ArrowRight',
	down: 'ArrowDown',
	space: 'Space'
};
const MODIFIER_KEYS: Record<Modifier, string> = {
	ctrl: 'Control',
	shift: 'Shift',
	alt: 'Alt',
	super: 'Meta'
};

export interface BrowserSession {
	grantId?: string;
	/** Dashboard origin that the session signs in to */
	origin: URL;
	startedAt: number;
	child: ChildProcess;
	/** Private HOME of the browser user; removed when the session ends */
	home: string;
	browser?: Browser;
	context?: BrowserContext;
	page?: Page;
	/** Ends the dashboard session that was created for this browser */
	revokeAuth: () => void;
	closed: boolean;
	/** Serializes input and navigation. Captures and recording frames do not wait. */
	queue: Promise<unknown>;
	/** Elements of the latest page read, by ref such as `e4`, with their labels */
	refs?: Map<string, { handle: ElementHandle; label: string }>;
	/** Last pointer position in viewport pixels, for gliding and the drawn pointer */
	pointer?: { x: number; y: number };
	/** What Brain did in this browser, for the timed log of a recording */
	actions?: { at: number; text: string }[];
}

export interface BrowserSessionOptions {
	startPath: string;
	/** The dashboard session cookie for this browser only */
	cookie: { name: string; value: string };
	revokeAuth: () => void;
	/** Screen size in CSS pixels; BROWSER_VIEWPORT when omitted */
	viewport?: { width: number; height: number };
	env?: NodeJS.ProcessEnv;
}

export interface BrowserCaptureOptions {
	boost?: boolean;
	quality?: ScreenshotQuality;
	crop?: Crop;
	input?: DisplayInputPlan;
}

const shared = globalThis as typeof globalThis & {
	__devharbourBrowserSessions?: Map<string, BrowserSession>;
};
const sharedTokens = globalThis as typeof globalThis & {
	__devharbourBrowserTokens?: Set<string>;
};
/**
 * Dashboard session tokens that belong to Brain browsers. The request hook refuses Brain
 * management with them, so a browser cannot grant itself more access.
 */
export const browserAuthTokens: Set<string> = (sharedTokens.__devharbourBrowserTokens ??=
	new Set());

/** Browser sessions by grant ID. */
export const browserSessions: Map<string, BrowserSession> = (shared.__devharbourBrowserSessions ??=
	new Map());

/** Dashboard origin that the browser opens: ORIGIN, or the loopback listener. */
export function browserOrigin(env: NodeJS.ProcessEnv = process.env): URL {
	if (env.ORIGIN) {
		const origin = new URL(env.ORIGIN);
		if (origin.protocol === 'https:' || origin.protocol === 'http:') return new URL(origin.origin);
	}
	return new URL(`http://127.0.0.1:${Number(env.PORT) || 3000}`);
}

/** Tailnet suffix of a MagicDNS dashboard host, such as `example.ts.net`. */
function tailnetSuffix(origin: URL): string | undefined {
	const labels = origin.hostname.split('.');
	if (origin.protocol !== 'https:' || labels.length < 4 || !origin.hostname.endsWith('.ts.net'))
		return undefined;
	return labels.slice(1).join('.');
}

/**
 * Whether the browser may load `url`: the dashboard origin, plus the HTTPS services of the
 * same tailnet, or the `.localhost` services of a loopback dashboard. Everything else is blocked.
 */
export function browserMayLoad(url: string, origin: URL): boolean {
	let target: URL;
	try {
		target = new URL(url);
	} catch {
		return false;
	}
	if (target.protocol === 'data:' || target.protocol === 'blob:' || target.href === 'about:blank')
		return true;
	// WebSockets follow the rules of their HTTP origin.
	const protocol =
		target.protocol === 'ws:' ? 'http:' : target.protocol === 'wss:' ? 'https:' : target.protocol;
	if (protocol !== 'http:' && protocol !== 'https:') return false;
	if (`${protocol}//${target.host}` === origin.origin) return true;
	const suffix = tailnetSuffix(origin);
	if (suffix) return protocol === 'https:' && target.hostname.endsWith(`.${suffix}`);
	const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
	return loopback && target.hostname.endsWith('.localhost');
}

/**
 * Chromium host rules for the browser process: only the hosts that `browserMayLoad` can accept
 * resolve. This also holds for workers and for a page that works around the socket guard.
 * Schemes and ports are checked by `browserMayLoad` and by the socket guard.
 */
export function browserHostRules(origin: URL): string {
	const hosts = [origin.hostname];
	const suffix = tailnetSuffix(origin);
	if (suffix) hosts.push(`*.${suffix}`);
	else if (['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))
		hosts.push('localhost', '*.localhost');
	return ['MAP * ~NOTFOUND', ...[...new Set(hosts)].map((host) => `EXCLUDE ${host}`)].join(', ');
}

/**
 * Page script that checks the address of every WebSocket when the page creates it. It keeps
 * the native WebSocket object: a replacement object breaks clients that inspect their socket,
 * such as noVNC. It is source text, so no bundler can change it; it mirrors `browserMayLoad`.
 */
const SOCKET_GUARD = `(policy) => {
	const Native = window.WebSocket;
	if (!Native) return;
	const allowed = (value) => {
		let target;
		try {
			target = new URL(String(value), location.href);
		} catch {
			return true; // The native constructor reports an invalid address.
		}
		const protocol =
			target.protocol === 'ws:' ? 'http:' : target.protocol === 'wss:' ? 'https:' : target.protocol;
		if (protocol !== 'http:' && protocol !== 'https:') return true; // Refused by the native constructor.
		if (protocol + '//' + target.host === policy.origin) return true;
		if (policy.suffix) return protocol === 'https:' && target.hostname.endsWith('.' + policy.suffix);
		return policy.loopback && target.hostname.endsWith('.localhost');
	};
	const guarded = new Proxy(Native, {
		construct(target, args, newTarget) {
			if (!allowed(args[0])) throw new DOMException('Blocked by DevHarbour', 'SecurityError');
			return Reflect.construct(target, args, newTarget);
		}
	});
	// A socket must not lead back to the unguarded constructor.
	Object.defineProperty(Native.prototype, 'constructor', { value: guarded, writable: true, configurable: true });
	window.WebSocket = guarded;
}`;

/** Resolve a dashboard path such as `/apps/devharbour/settings`; refuse other origins. */
export function dashboardUrl(path: unknown, origin: URL): URL {
	const invalid =
		typeof path !== 'string' ||
		!path.startsWith('/') ||
		path.startsWith('//') ||
		path.length > PATH_LIMIT ||
		path.includes('\\') ||
		[...path].some((character) => {
			const code = character.charCodeAt(0);
			return code < 0x20 || code === 0x7f;
		});
	if (invalid)
		throw new DisplayInputError(
			'path must be a dashboard path that starts with one /, such as /apps/devharbour/settings'
		);
	const url = new URL(path as string, origin);
	if (url.origin !== origin.origin)
		throw new DisplayInputError('path must stay on the DevHarbour dashboard');
	return url;
}

/** Playwright key name for a display-input key: a named key or one character. */
export function playwrightKey(key: string): string {
	const named = NAMED_KEYS[key.toLowerCase()];
	if (named) return named;
	const functionKey = /^f([1-9]|1[0-2])$/i.exec(key);
	return functionKey ? `F${functionKey[1]}` : key;
}

/** Browser host script; the runtime image copies it next to the other scripts. */
function hostScript(): string {
	return join(process.cwd(), 'scripts', 'browser-host.mjs');
}

/** Read the endpoint line of the host, or fail when it exits or does not answer in time. */
function endpointOf(child: ChildProcess): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const lines = createInterface({ input: child.stdout! });
		const fail = (message: string) => {
			clearTimeout(timer);
			lines.close();
			reject(new Error(message));
		};
		const timer = setTimeout(() => fail('The browser did not start in time'), START_MS);
		lines.once('line', (line) => {
			clearTimeout(timer);
			lines.close();
			// Keep reading, so later output can never block the host.
			child.stdout?.resume();
			try {
				const value: unknown = JSON.parse(line).wsEndpoint;
				if (typeof value === 'string' && value.startsWith('ws://127.0.0.1:')) return resolve(value);
			} catch {
				// Reported below.
			}
			reject(new Error('The browser reported an invalid endpoint'));
		});
		child.once('error', (cause) => fail(cause.message));
		child.once('exit', (code) => fail(`The browser stopped during startup (${code})`));
	});
}

/**
 * Start the browser host with a private HOME and only the variables that Chromium needs, so
 * no dashboard password or token reaches it. As root, it runs as an unprivileged user; libuv
 * also drops the supplementary groups, including the Docker socket group. `hostRules` limits
 * the hosts that Chromium resolves.
 */
async function startHost(
	home: string,
	hostRules: string
): Promise<{ child: ChildProcess; endpoint: string }> {
	const root = process.getuid?.() === 0;
	const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH;
	const child = spawn(process.execPath, [hostScript()], {
		cwd: process.cwd(),
		env: {
			PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
			HOME: home,
			TMPDIR: home,
			LANG: 'en_US.UTF-8',
			DEVHARBOUR_BROWSER_HOST_RULES: hostRules,
			...(browsers ? { PLAYWRIGHT_BROWSERS_PATH: browsers } : {})
		},
		stdio: ['pipe', 'pipe', 'pipe'],
		...(root ? { uid: UNPRIVILEGED_ID, gid: UNPRIVILEGED_ID } : {})
	});
	child.stdin?.on('error', () => {});
	let errors = '';
	child.stderr?.on('data', (chunk: Buffer) => {
		errors = `${errors}${chunk}`.slice(-2000);
	});
	try {
		return { child, endpoint: await endpointOf(child) };
	} catch (cause) {
		child.kill('SIGKILL');
		console.error('[brain] browser start failed', errors.trim() || cause);
		throw new ScreenshotError(
			'The browser could not start. Check that the runtime image includes Playwright Chromium.',
			502
		);
	}
}

/**
 * Block every request and WebSocket outside the allowed origins. Requests are checked on the
 * network route. Sockets are checked in the page, so an allowed socket stays a native one.
 */
async function guardNetwork(context: BrowserContext, origin: URL): Promise<void> {
	await context.route('**/*', (route) =>
		browserMayLoad(route.request().url(), origin)
			? route.continue()
			: route.abort('blockedbyclient')
	);
	const policy = {
		origin: origin.origin,
		suffix: tailnetSuffix(origin),
		loopback: ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
	};
	await context.addInitScript(`(${SOCKET_GUARD})(${JSON.stringify(policy)})`);
}

/** Stop the browser and its host, revoke its dashboard session and remove its files. */
export async function discardBrowserSession(session: BrowserSession): Promise<void> {
	if (session.closed) return;
	session.closed = true;
	session.revokeAuth();
	await session.context?.close().catch(() => {});
	await session.browser?.close().catch(() => {});
	const { child } = session;
	child.stdin?.end();
	if (child.exitCode === null && child.signalCode === null) {
		const exited = new Promise<boolean>((resolve) => child.once('exit', () => resolve(true)));
		child.kill('SIGTERM');
		if (!(await Promise.race([exited, sleep(STOP_MS).then(() => false)]))) child.kill('SIGKILL');
	}
	await rm(session.home, { recursive: true, force: true }).catch(() => {});
}

/**
 * Start Chromium, sign it in with the dedicated cookie and open the start page. The session
 * is not usable by Brain until `bindBrowserSession` attaches it to a grant.
 */
export async function openBrowserSession(options: BrowserSessionOptions): Promise<BrowserSession> {
	const origin = browserOrigin(options.env);
	const start = dashboardUrl(options.startPath, origin);
	const home = await mkdtemp(join(tmpdir(), 'devharbour-browser-'));
	let session: BrowserSession | undefined;
	try {
		if (process.getuid?.() === 0) await chown(home, UNPRIVILEGED_ID, UNPRIVILEGED_ID);
		const { child, endpoint } = await startHost(home, browserHostRules(origin));
		session = {
			origin,
			startedAt: Date.now(),
			child,
			home,
			revokeAuth: options.revokeAuth,
			closed: false,
			queue: Promise.resolve()
		};
		const { chromium } = (await import(
			/* @vite-ignore */ PLAYWRIGHT_MODULE
		)) as typeof import('playwright');
		session.browser = await chromium.connect(endpoint, { timeout: START_MS });
		const context = await session.browser.newContext({
			viewport: { ...(options.viewport ?? BROWSER_VIEWPORT) },
			deviceScaleFactor: 1,
			serviceWorkers: 'block',
			acceptDownloads: false,
			locale: 'en-US'
		});
		session.context = context;
		await guardNetwork(context, origin);
		await context.addCookies([
			{
				...options.cookie,
				url: origin.origin,
				httpOnly: true,
				secure: origin.protocol === 'https:',
				sameSite: 'Lax'
			}
		]);
		const page = await context.newPage();
		session.page = page;
		page.setDefaultTimeout(NAVIGATION_MS);
		// Brain drives one page. Close pop-ups instead of letting them run unseen.
		context.on('page', (popup) => {
			if (popup !== page) void popup.close().catch(() => {});
		});
		await page.goto(start.href, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_MS });
		if (new URL(page.url()).pathname === '/login')
			throw new ScreenshotError('DevHarbour did not accept the browser sign-in.', 502);
		return session;
	} catch (cause) {
		if (session) await discardBrowserSession(session);
		else {
			options.revokeAuth();
			await rm(home, { recursive: true, force: true }).catch(() => {});
		}
		if (cause instanceof ScreenshotError || cause instanceof DisplayInputError) throw cause;
		console.error('[brain] browser session failed', cause);
		throw new ScreenshotError(`The browser could not open ${start.pathname}.`, 502);
	}
}

/** Attach a started session to its grant, so the Brain tools can use it. */
export function bindBrowserSession(session: BrowserSession, grantId: string): void {
	session.grantId = grantId;
	browserSessions.set(grantId, session);
}

/** End the browser of one grant. Revoking the grant calls this. */
export function closeBrowserSession(grantId: string): Promise<void> {
	const session = browserSessions.get(grantId);
	if (!session) return Promise.resolve();
	browserSessions.delete(grantId);
	return discardBrowserSession(session);
}

/** End every browser, when the dashboard shuts down. */
export async function closeAllBrowserSessions(): Promise<void> {
	await Promise.all([...browserSessions.keys()].map(closeBrowserSession));
}

/** True while the browser of a grant runs, stays connected and has its page. */
export function browserSessionAlive(grantId: string): boolean {
	const session = browserSessions.get(grantId);
	return Boolean(
		session &&
		!session.closed &&
		session.child.exitCode === null &&
		session.child.signalCode === null &&
		session.browser?.isConnected() &&
		session.page &&
		!session.page.isClosed()
	);
}

/** Current page of a grant: a dashboard path, or the full URL of another allowed origin. */
export function browserLocation(grantId: string): string | undefined {
	const session = browserSessions.get(grantId);
	if (!session?.page || session.page.isClosed()) return undefined;
	try {
		const url = new URL(session.page.url());
		return url.origin === session.origin.origin ? `${url.pathname}${url.search}` : url.href;
	} catch {
		return undefined;
	}
}

/** The live page of a grant, or a refusal that tells Brain to ask for a new grant. */
export function livePage(grantId: string): { session: BrowserSession; page: Page } {
	const session = browserSessions.get(grantId);
	if (!session?.page || !browserSessionAlive(grantId))
		throw new ScreenshotError(
			'The browser session closed. Ask the operator for a new browser grant.',
			409
		);
	return { session, page: session.page };
}

const ACTION_LOG_LIMIT = 500;

/** Record one action with its time; the oldest entries go first when the log is full. */
export function logBrowserAction(session: BrowserSession, text: string): void {
	const log = (session.actions ??= []);
	log.push({ at: Date.now(), text: text.slice(0, 200) });
	if (log.length > ACTION_LOG_LIMIT) log.splice(0, log.length - ACTION_LOG_LIMIT);
}

/** Actions of a grant between two times, as seconds from `from`, for a recording view. */
export function browserActionLog(
	grantId: string,
	from: number,
	to: number
): { at_seconds: number; action: string }[] {
	return (browserSessions.get(grantId)?.actions ?? [])
		.filter((entry) => entry.at >= from && entry.at <= to)
		.map((entry) => ({
			at_seconds: Math.round((entry.at - from) / 100) / 10,
			action: entry.text
		}));
}

/** Run input or navigation after the previous input of the same session has finished. */
export function exclusive<T>(session: BrowserSession, work: () => Promise<T>): Promise<T> {
	const run = session.queue.then(work, work);
	session.queue = run.catch(() => undefined);
	return run;
}

/** Keep refusals and validation errors; report other browser failures without internals. */
export function browserFailure(cause: unknown, message: string): never {
	if (
		cause instanceof ScreenshotError ||
		cause instanceof DisplayInputError ||
		(cause instanceof Error && cause.name === 'BrainAccessError')
	)
		throw cause;
	console.error('[brain] browser operation failed', cause);
	throw new ScreenshotError(message, 502);
}

/** Read the viewport, or one region of it, as raw RGBX pixels. */
async function readFrame(page: Page, crop?: Crop): Promise<Frame> {
	const { default: jpeg } = await import('jpeg-js');
	const shot = await page.screenshot({
		type: 'jpeg',
		quality: 100,
		timeout: CAPTURE_MS,
		scale: 'css',
		...(crop ? { clip: crop } : {})
	});
	const decoded = jpeg.decode(shot, { useTArray: true, formatAsRGBA: true });
	const pixels = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
	return { width: decoded.width, height: decoded.height, pixels };
}

/** Send one action through Playwright. Pressed buttons are tracked for the final release. */
async function sendAction(
	page: Page,
	action: DisplayAction,
	holdDrag: boolean,
	pressed: Set<PointerButton>,
	held: Set<string>
): Promise<void> {
	switch (action.type) {
		case 'move':
			return page.mouse.move(action.x, action.y);
		case 'click':
			return page.mouse.click(action.x, action.y, {
				button: action.button,
				clickCount: action.count
			});
		case 'hold':
			await page.mouse.move(action.x, action.y);
			await page.mouse.down({ button: action.button });
			pressed.add(action.button);
			return;
		case 'drag':
			await page.mouse.move(action.x, action.y);
			await page.mouse.down({ button: action.button });
			pressed.add(action.button);
			await page.mouse.move(action.toX, action.toY, { steps: DRAG_STEPS });
			if (holdDrag) return;
			await page.mouse.up({ button: action.button });
			pressed.delete(action.button);
			return;
		case 'scroll': {
			await page.mouse.move(action.x, action.y);
			const distance = action.amount * SCROLL_STEP;
			const horizontal = action.direction === 'left' || action.direction === 'right';
			const sign = action.direction === 'up' || action.direction === 'left' ? -1 : 1;
			return page.mouse.wheel(horizontal ? sign * distance : 0, horizontal ? 0 : sign * distance);
		}
		case 'type':
			return page.keyboard.type(action.text);
		case 'key': {
			const modifiers = action.modifiers.map((modifier) => MODIFIER_KEYS[modifier]);
			for (const modifier of modifiers) {
				await page.keyboard.down(modifier);
				held.add(modifier);
			}
			await page.keyboard.press(playwrightKey(action.key));
			for (const modifier of modifiers.reverse()) {
				await page.keyboard.up(modifier);
				held.delete(modifier);
			}
			return;
		}
		case 'wait':
			await sleep(action.ms);
	}
}

/**
 * Send the actions in order, wait for the page to settle and read one frame. Every pressed
 * button and modifier is released at the end, also after a failure.
 */
async function sendInput(page: Page, plan: DisplayInputPlan, crop?: Crop): Promise<Frame> {
	const pressed = new Set<PointerButton>();
	const held = new Set<string>();
	const release = async () => {
		for (const key of held) await page.keyboard.up(key).catch(() => {});
		held.clear();
		for (const button of pressed) await page.mouse.up({ button }).catch(() => {});
		pressed.clear();
	};
	const captureWhilePressed = plan.captureWhileDragging || plan.actions.at(-1)?.type === 'hold';
	try {
		for (const [index, action] of plan.actions.entries()) {
			const holdDrag = Boolean(plan.captureWhileDragging) && index === plan.actions.length - 1;
			await sendAction(page, action, holdDrag, pressed, held);
		}
		if (!captureWhilePressed) await release();
		await sleep(plan.settleMs);
		return await readFrame(page, crop);
	} finally {
		await release();
	}
}

/**
 * Capture the browser page of a grant, optionally after authorized input. Viewport pixels are
 * display pixels, so the geometry has the same meaning as for a VNC display.
 */
export async function captureBrowser(
	grantId: string,
	options: BrowserCaptureOptions = {}
): Promise<CapturedDisplay> {
	const { session, page } = livePage(grantId);
	const display = page.viewportSize() ?? { ...BROWSER_VIEWPORT };
	checkBounds(display.width, display.height, options.input?.actions, options.crop);
	try {
		const input = options.input;
		const frame = input
			? await exclusive(session, async () => {
					await input.authorize();
					logBrowserAction(session, summarizeActions(input.actions));
					return sendInput(page, input, options.crop);
				})
			: await readFrame(page, options.crop);
		const encoded = await encodeFrame(frame, options);
		return { ...encoded, display, region: options.crop ?? { x: 0, y: 0, ...display } };
	} catch (cause) {
		browserFailure(cause, 'Could not capture the browser page. Try again.');
	}
}

/** Open a dashboard path in the browser of a grant, after the input permission check. */
export async function navigateBrowser(
	grantId: string,
	path: unknown,
	authorize: () => Promise<void>
): Promise<{ location: string; title: string; status?: number }> {
	const { session, page } = livePage(grantId);
	const url = dashboardUrl(path, session.origin);
	try {
		return await exclusive(session, async () => {
			await authorize();
			logBrowserAction(session, `open ${url.pathname}${url.search}`);
			const response = await page.goto(url.href, {
				waitUntil: 'domcontentloaded',
				timeout: NAVIGATION_MS
			});
			return {
				location: browserLocation(grantId) ?? url.pathname,
				title: await page.title(),
				...(response ? { status: response.status() } : {})
			};
		});
	} catch (cause) {
		browserFailure(cause, `Could not open ${url.pathname} in the browser.`);
	}
}

/** Read recording frames from the browser page of a grant; the shape matches VNC frames. */
export async function openBrowserFrames(
	grantId: string,
	crop: Crop | undefined,
	signal: AbortSignal
): Promise<{ read: () => Promise<Frame>; close: () => void }> {
	const { page } = livePage(grantId);
	const display = page.viewportSize() ?? { ...BROWSER_VIEWPORT };
	checkBounds(display.width, display.height, undefined, crop);
	if (crop && (crop.width < 2 || crop.height < 2))
		throw new DisplayInputError('A recording region must be at least 2 by 2 pixels.');
	signal.throwIfAborted();
	return {
		read: async () => {
			signal.throwIfAborted();
			if (!browserSessionAlive(grantId)) throw new Error('The browser session closed');
			return readFrame(page, crop);
		},
		close: () => {}
	};
}

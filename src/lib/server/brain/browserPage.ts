/**
 * Page reading and element actions for a granted DevHarbour browser. Brain reads the visible
 * controls of the page and of its frames as text with short refs such as `e4`, then acts on a
 * ref: the drawn pointer glides to the element and clicks or types there, so the live view and
 * a recording show every step. Refs belong to the latest read; the next read replaces them.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { ElementHandle, Frame as PageFrame, Page } from 'playwright';
import { DisplayInputError } from '../displayInput.js';
import {
	BROWSER_VIEWPORT,
	browserFailure,
	browserLocation,
	browserSessionAlive,
	browserSessions,
	exclusive,
	livePage,
	logBrowserAction,
	playwrightKey,
	type BrowserSession
} from './browser.js';
import { COLLECT_SOURCE, POINTER_SOURCE } from './browserScripts.js';

const READ_LIMIT = 250;
const ACTION_LIMIT = 10;
const WAIT_LIMIT_MS = 5000;
const TEXT_LIMIT = 500;
const ELEMENT_MS = 3000;
const LOAD_MS = 5000;
const TYPE_DELAY_MS = 35;
/** Pointer glide: one step per this many pixels, at most this many steps, this far apart */
const GLIDE_STEP_PX = 18;
const GLIDE_MAX_STEPS = 36;
const GLIDE_STEP_MS = 12;
const SCROLL_STEP = 100;
const LIVE_QUALITY = 70;
export const SETTLE_DEFAULT_MS = 600;
export const SETTLE_MAX_MS = 3000;

type Button = 'left' | 'middle' | 'right';
type Direction = 'up' | 'down' | 'left' | 'right';
const MODIFIERS = { ctrl: 'Control', shift: 'Shift', alt: 'Alt', super: 'Meta' } as const;
type ModifierName = keyof typeof MODIFIERS;
const KEY_NAMES = new Set([
	'return',
	'enter',
	'escape',
	'tab',
	'backspace',
	'delete',
	'insert',
	'home',
	'end',
	'page_up',
	'page_down',
	'left',
	'up',
	'right',
	'down',
	'space',
	...Array.from({ length: 12 }, (_, index) => `f${index + 1}`)
]);

interface ReadItem {
	role: string;
	name: string;
	states: string[];
	value?: string;
	level?: number;
}
export interface PageElement extends ReadItem {
	ref: string;
	/** Center of the visible part of the element, in viewport pixels */
	x: number;
	y: number;
}
export interface PageFrameRead {
	/** Origin and path of a child frame; undefined for the top page */
	url?: string;
	box?: { x: number; y: number; width: number; height: number };
	elements: PageElement[];
}
export interface PageRead {
	title: string;
	location: string;
	viewport: { width: number; height: number };
	pointer?: { x: number; y: number };
	frames: PageFrameRead[];
	truncated: boolean;
}

export type PageAction =
	| { type: 'click'; ref: string; button: Button; count: 1 | 2 }
	| { type: 'hover'; ref: string }
	| { type: 'fill'; ref: string; text: string }
	| { type: 'select'; ref: string; value: string }
	| { type: 'press'; key: string; modifiers: ModifierName[] }
	| { type: 'scroll'; ref?: string; direction: Direction; amount: number }
	| { type: 'wait'; ms: number };

type Box = { x: number; y: number; width: number; height: number };

/** Intersect two boxes; undefined when they do not overlap. */
function intersect(a: Box, b: Box): Box | undefined {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);
	return right - x >= 1 && bottom - y >= 1
		? { x, y, width: right - x, height: bottom - y }
		: undefined;
}

/** Origin and path of a frame URL; query strings can hold tokens, so they stay out. */
function frameName(url: string): string {
	try {
		const parsed = new URL(url);
		return `${parsed.origin}${parsed.pathname}`;
	} catch {
		return 'frame';
	}
}

/** Label of an element for logs and errors, for example `button "Maximize"`. */
export function elementLabel(item: Pick<ReadItem, 'role' | 'name'>): string {
	return `${item.role} ${JSON.stringify(item.name || '(no name)')}`;
}

/** Run the collector in one frame and return its items with their element handles. */
async function collectFrame(
	frame: PageFrame,
	limit: number
): Promise<{ items: ReadItem[]; handles: ElementHandle[] }> {
	const result = await frame.evaluateHandle(`(${COLLECT_SOURCE})(${limit})`);
	try {
		const items = (await (await result.getProperty('items')).jsonValue()) as ReadItem[];
		const nodes = await result.getProperty('nodes');
		const properties = [...(await nodes.getProperties()).entries()]
			.filter(([key]) => /^\d+$/.test(key))
			.sort(([a], [b]) => Number(a) - Number(b));
		await nodes.dispose();
		const handles = properties.map(([, handle]) => handle.asElement() as ElementHandle);
		return { items, handles };
	} finally {
		await result.dispose();
	}
}

/** Visible area of a child frame in viewport pixels; undefined when it is not on screen. */
async function frameBox(frame: PageFrame, viewport: Box): Promise<Box | undefined> {
	const element = await frame.frameElement().catch(() => undefined);
	if (!element) return undefined;
	const box = await element.boundingBox().catch(() => null);
	await element.dispose();
	return box ? intersect(box, viewport) : undefined;
}

/** Read the page and its visible frames, and replace the refs of the session. */
async function readPage(session: BrowserSession, page: Page): Promise<PageRead> {
	const size = page.viewportSize() ?? { ...BROWSER_VIEWPORT };
	const viewport = { x: 0, y: 0, ...size };
	for (const entry of session.refs?.values() ?? []) await entry.handle.dispose().catch(() => {});
	const refs = (session.refs = new Map());
	const frames: PageFrameRead[] = [];
	let truncated = false;
	for (const frame of [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())]) {
		if (frame.isDetached()) continue;
		const main = frame === page.mainFrame();
		const area = main ? viewport : await frameBox(frame, viewport);
		if (!area) continue;
		const remaining = READ_LIMIT - refs.size;
		if (remaining <= 0) {
			truncated = true;
			break;
		}
		const { items, handles } = await collectFrame(frame, remaining).catch(() => ({
			items: [] as ReadItem[],
			handles: [] as ElementHandle[]
		}));
		if (items.length >= remaining) truncated = true;
		const elements: PageElement[] = [];
		for (const [index, item] of items.entries()) {
			const handle = handles[index];
			const box = handle && (await handle.boundingBox().catch(() => null));
			const visible = box ? intersect(box, area) : undefined;
			if (!handle || !visible) {
				await handle?.dispose().catch(() => {});
				continue;
			}
			const ref = `e${refs.size + 1}`;
			refs.set(ref, { handle, label: elementLabel(item) });
			elements.push({
				...item,
				ref,
				x: Math.round(visible.x + visible.width / 2),
				y: Math.round(visible.y + visible.height / 2)
			});
		}
		for (const handle of handles.slice(items.length)) await handle.dispose().catch(() => {});
		if (main || elements.length)
			frames.push(main ? { elements } : { url: frameName(frame.url()), box: area, elements });
	}
	return {
		title: await page.title().catch(() => ''),
		location: (session.grantId && browserLocation(session.grantId)) || frameName(page.url()),
		viewport: size,
		...(session.pointer && { pointer: session.pointer }),
		frames,
		truncated
	};
}

/** The text that Brain receives for a page read. */
export function formatPageRead(read: PageRead): string {
	const pointer = read.pointer ? ` · pointer ${read.pointer.x},${read.pointer.y}` : '';
	const lines = [
		`Page ${JSON.stringify(read.title)} at ${read.location} · viewport ${read.viewport.width} x ${read.viewport.height}${pointer}`
	];
	for (const frame of read.frames) {
		lines.push(
			frame.box
				? `Frame ${frame.url} at ${Math.round(frame.box.x)},${Math.round(frame.box.y)} (${Math.round(frame.box.width)} x ${Math.round(frame.box.height)}):`
				: 'Top page:'
		);
		if (!frame.elements.length) lines.push('  (no visible controls)');
		for (const element of frame.elements) {
			const level = element.level ? ` level ${element.level}` : '';
			const value = element.value !== undefined ? ` value ${JSON.stringify(element.value)}` : '';
			const states = element.states.length ? ` [${element.states.join(', ')}]` : '';
			lines.push(
				`  ${element.ref} ${element.role}${level} ${JSON.stringify(element.name)}${value}${states} at ${element.x},${element.y}`
			);
		}
	}
	if (read.truncated) lines.push(`Only the first ${READ_LIMIT} controls are listed.`);
	lines.push('Act on a ref with act_in_browser. Refs expire at the next read.');
	return lines.join('\n');
}

/** Read the visible controls of the browser page of a grant. */
export async function readBrowserPage(grantId: string): Promise<PageRead> {
	const { session, page } = livePage(grantId);
	try {
		return await exclusive(session, () => readPage(session, page));
	} catch (cause) {
		browserFailure(cause, 'Could not read the browser page. Try again.');
	}
}

/** Validate the actions of act_in_browser; the messages name the field to fix. */
export function parsePageActions(value: unknown): PageAction[] {
	if (!Array.isArray(value) || value.length < 1 || value.length > ACTION_LIMIT)
		throw new DisplayInputError(`actions must list 1 to ${ACTION_LIMIT} actions`);
	let waited = 0;
	return value.map((raw, index) => {
		const where = `actions[${index}]`;
		if (!raw || typeof raw !== 'object' || Array.isArray(raw))
			throw new DisplayInputError(`${where} must be an object`);
		const action = raw as Record<string, unknown>;
		const only = (...keys: string[]) => {
			for (const key of Object.keys(action))
				if (key !== 'type' && !keys.includes(key))
					throw new DisplayInputError(`${where} (${String(action.type)}) does not take ${key}`);
		};
		const ref = (optional = false): string | undefined => {
			if (optional && action.ref === undefined) return undefined;
			if (typeof action.ref !== 'string' || !/^e[1-9]\d{0,3}$/.test(action.ref))
				throw new DisplayInputError(`${where}.ref must be a ref such as e4 from read_browser_page`);
			return action.ref;
		};
		const textField = (key: string, limit: number): string => {
			const text = action[key];
			if (typeof text !== 'string' || text.length > limit)
				throw new DisplayInputError(`${where}.${key} must be text of at most ${limit} characters`);
			return text;
		};
		switch (action.type) {
			case 'click': {
				only('ref', 'button', 'count');
				const button = action.button ?? 'left';
				if (button !== 'left' && button !== 'middle' && button !== 'right')
					throw new DisplayInputError(`${where}.button must be left, middle or right`);
				const count = action.count ?? 1;
				if (count !== 1 && count !== 2)
					throw new DisplayInputError(`${where}.count must be 1 or 2`);
				return { type: 'click', ref: ref() as string, button, count };
			}
			case 'hover':
				only('ref');
				return { type: 'hover', ref: ref() as string };
			case 'fill':
				only('ref', 'text');
				return { type: 'fill', ref: ref() as string, text: textField('text', TEXT_LIMIT) };
			case 'select':
				only('ref', 'value');
				return { type: 'select', ref: ref() as string, value: textField('value', 200) };
			case 'press': {
				only('key', 'modifiers');
				const key = textField('key', 20);
				if ([...key].length !== 1 && !KEY_NAMES.has(key.toLowerCase()))
					throw new DisplayInputError(
						`${where}.key must be one character or a key name such as enter`
					);
				const modifiers = action.modifiers ?? [];
				if (
					!Array.isArray(modifiers) ||
					modifiers.some(
						(modifier) => !(Object.keys(MODIFIERS) as string[]).includes(String(modifier))
					)
				)
					throw new DisplayInputError(`${where}.modifiers may hold ctrl, shift, alt and super`);
				return { type: 'press', key, modifiers: [...new Set(modifiers as ModifierName[])] };
			}
			case 'scroll': {
				only('ref', 'direction', 'amount');
				const direction = action.direction ?? 'down';
				if (!['up', 'down', 'left', 'right'].includes(String(direction)))
					throw new DisplayInputError(`${where}.direction must be up, down, left or right`);
				const amount = action.amount ?? 3;
				if (!Number.isInteger(amount) || (amount as number) < 1 || (amount as number) > 20)
					throw new DisplayInputError(`${where}.amount must be an integer from 1 to 20`);
				return {
					type: 'scroll',
					ref: ref(true),
					direction: direction as Direction,
					amount: amount as number
				};
			}
			case 'wait': {
				only('ms');
				const ms = action.ms;
				if (!Number.isInteger(ms) || (ms as number) < 0 || (ms as number) > 2000)
					throw new DisplayInputError(`${where}.ms must be an integer from 0 to 2000`);
				waited += ms as number;
				if (waited > WAIT_LIMIT_MS)
					throw new DisplayInputError(`wait actions may total at most ${WAIT_LIMIT_MS} ms`);
				return { type: 'wait', ms: ms as number };
			}
			default:
				throw new DisplayInputError(
					`${where}.type must be click, hover, fill, select, press, scroll or wait`
				);
		}
	});
}

/** Draw the pointer in the top document; a page that is navigating just misses one frame. */
async function drawPointer(page: Page, x: number, y: number, press = false): Promise<void> {
	await page
		.evaluate(
			`(${POINTER_SOURCE})(${JSON.stringify({ x: Math.round(x), y: Math.round(y), press })})`
		)
		.catch(() => {});
}

/** Move the mouse and the drawn pointer to `to` along an eased path, so viewers can follow it. */
async function glide(session: BrowserSession, page: Page, to: { x: number; y: number }) {
	const size = page.viewportSize() ?? BROWSER_VIEWPORT;
	const from = session.pointer ?? { x: Math.round(size.width / 2), y: Math.round(size.height / 2) };
	const steps = Math.max(
		1,
		Math.min(GLIDE_MAX_STEPS, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / GLIDE_STEP_PX))
	);
	for (let step = 1; step <= steps; step++) {
		const t = step / steps;
		// Ease in and out: slow start, fast middle, gentle arrival.
		const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
		const x = from.x + (to.x - from.x) * eased;
		const y = from.y + (to.y - from.y) * eased;
		await page.mouse.move(x, y);
		await drawPointer(page, x, y);
		if (step < steps) await sleep(GLIDE_STEP_MS);
	}
	session.pointer = { x: Math.round(to.x), y: Math.round(to.y) };
}

/** Find a ref of the latest read on the page, scrolled into view, and its center point. */
async function target(
	session: BrowserSession,
	page: Page,
	ref: string,
	scroll = true
): Promise<{ handle: ElementHandle; label: string; x: number; y: number }> {
	const entry = session.refs?.get(ref);
	if (!entry)
		throw new DisplayInputError(`${ref} is not in the latest page read. Read the page again.`);
	const gone = new DisplayInputError(
		`${ref} (${entry.label}) is no longer on the page. Read the page again.`
	);
	if (scroll)
		await entry.handle.scrollIntoViewIfNeeded({ timeout: ELEMENT_MS }).catch(() => {
			throw gone;
		});
	const box = await entry.handle.boundingBox().catch(() => null);
	if (!box) throw gone;
	const size = page.viewportSize() ?? BROWSER_VIEWPORT;
	const clamp = (value: number, max: number) => Math.min(Math.max(Math.round(value), 1), max - 2);
	return {
		handle: entry.handle,
		label: entry.label,
		x: clamp(box.x + box.width / 2, size.width),
		y: clamp(box.y + box.height / 2, size.height)
	};
}

/** Run one action; returns the log text, for example `click button "Maximize"`. */
async function runAction(session: BrowserSession, page: Page, action: PageAction): Promise<string> {
	switch (action.type) {
		case 'click': {
			const point = await target(session, page, action.ref);
			await glide(session, page, point);
			await drawPointer(page, point.x, point.y, true);
			await page.mouse.click(point.x, point.y, { button: action.button, clickCount: action.count });
			return `${action.count === 2 ? 'double-click' : 'click'} ${point.label}`;
		}
		case 'hover': {
			const point = await target(session, page, action.ref);
			await glide(session, page, point);
			return `point at ${point.label}`;
		}
		case 'fill': {
			const point = await target(session, page, action.ref);
			await glide(session, page, point);
			await drawPointer(page, point.x, point.y, true);
			await page.mouse.click(point.x, point.y);
			const secret = await point.handle
				.evaluate(
					(element) => String((element as unknown as { type?: unknown }).type) === 'password'
				)
				.catch(() => false);
			await point.handle.fill('', { timeout: ELEMENT_MS });
			await page.keyboard.type(action.text, { delay: TYPE_DELAY_MS });
			const typed = secret ? 'a password' : JSON.stringify(action.text.slice(0, 60));
			return `type ${typed} into ${point.label}`;
		}
		case 'select': {
			const point = await target(session, page, action.ref);
			await glide(session, page, point);
			await drawPointer(page, point.x, point.y, true);
			await point.handle.selectOption(action.value, { timeout: ELEMENT_MS });
			return `choose ${JSON.stringify(action.value)} in ${point.label}`;
		}
		case 'press': {
			const modifiers = action.modifiers.map((modifier) => MODIFIERS[modifier]);
			for (const modifier of modifiers) await page.keyboard.down(modifier);
			try {
				await page.keyboard.press(playwrightKey(action.key));
			} finally {
				for (const modifier of [...modifiers].reverse()) await page.keyboard.up(modifier);
			}
			return `press ${[...action.modifiers, action.key].join('+')}`;
		}
		case 'scroll': {
			const point = action.ref ? await target(session, page, action.ref, false) : undefined;
			if (point) await glide(session, page, point);
			const distance = action.amount * SCROLL_STEP;
			const horizontal = action.direction === 'left' || action.direction === 'right';
			const sign = action.direction === 'up' || action.direction === 'left' ? -1 : 1;
			await page.mouse.wheel(horizontal ? sign * distance : 0, horizontal ? 0 : sign * distance);
			return `scroll ${action.direction}${point ? ` in ${point.label}` : ''}`;
		}
		case 'wait':
			await sleep(action.ms);
			return `wait ${action.ms} ms`;
	}
}

/**
 * Run ref actions in the browser of a grant after the input permission check, let the page
 * settle and read it again. Each finished action enters the action log of the session.
 */
export async function actInBrowser(
	grantId: string,
	actions: PageAction[],
	options: { settleMs: number; authorize: () => Promise<void> }
): Promise<{ done: string[]; read: PageRead }> {
	const { session, page } = livePage(grantId);
	const done: string[] = [];
	try {
		return await exclusive(session, async () => {
			await options.authorize();
			for (const action of actions) {
				const text = await runAction(session, page, action);
				done.push(text);
				logBrowserAction(session, text);
			}
			await sleep(options.settleMs);
			await page.waitForLoadState('domcontentloaded', { timeout: LOAD_MS }).catch(() => {});
			return { done, read: await readPage(session, page) };
		});
	} catch (cause) {
		const finished = done.length ? ` Finished first: ${done.join('; ')}.` : '';
		if (cause instanceof DisplayInputError)
			throw new DisplayInputError(`${cause.message}${finished}`);
		browserFailure(cause, `Could not finish the browser actions.${finished} Read the page again.`);
	}
}

/** Grant ID of the open browser session, if any; there is at most one. */
export function activeBrowserGrant(): string | undefined {
	return [...browserSessions.keys()].find((grantId) => browserSessionAlive(grantId));
}

/** One JPEG of the browser page for the live view; undefined when the session closed. */
export async function liveBrowserFrame(grantId: string): Promise<Buffer | undefined> {
	if (!browserSessionAlive(grantId)) return undefined;
	const page = browserSessions.get(grantId)?.page;
	return page
		?.screenshot({ type: 'jpeg', quality: LIVE_QUALITY, scale: 'css', timeout: ELEMENT_MS })
		.catch(() => undefined);
}

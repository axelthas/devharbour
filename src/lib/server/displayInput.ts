/**
 * Parse, check and encode the bounded display input that Brain can send to a granted VNC
 * display. The module does no I/O. The capture module writes the encoded RFB client messages
 * to its own session after the operator's grant is checked again.
 *
 * Coordinates are full display pixels. Bounds are known only after the RFB handshake, so
 * parsing checks shape and limits, and `checkBounds` checks positions against the display.
 */

export const INPUT_LIMITS = {
	actions: 20,
	textLength: 200,
	waitMs: 2000,
	totalWaitMs: 5000,
	settleMs: 3000,
	scrollAmount: 20,
	coordinate: 65535
} as const;

/** Time between press and release, so applications see two separate events. */
const PRESS_GAP_MS = 20;
/** Intermediate pointer positions of a drag, so applications see motion. */
const DRAG_STEPS = 10;
const DRAG_STEP_MS = 15;

export type PointerButton = 'left' | 'middle' | 'right';
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';
export type Modifier = 'ctrl' | 'shift' | 'alt' | 'super';

export type DisplayAction =
	| { type: 'hold'; x: number; y: number; button: PointerButton }
	| { type: 'move'; x: number; y: number }
	| { type: 'click'; x: number; y: number; button: PointerButton; count: 1 | 2 }
	| { type: 'drag'; x: number; y: number; toX: number; toY: number; button: PointerButton }
	| { type: 'scroll'; x: number; y: number; direction: ScrollDirection; amount: number }
	| { type: 'type'; text: string }
	| { type: 'key'; key: string; keysym: number; modifiers: Modifier[] }
	| { type: 'wait'; ms: number };

/** A display region in full display pixels. */
export interface Crop {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Bytes to write to the RFB session, or milliseconds to wait. */
export type InputStep = Buffer | number;

export interface EncodedInput {
	steps: InputStep[];
	/** Releases every button and modifier. Written also after a failure during input. */
	release: Buffer;
}

export class DisplayInputError extends Error {
	readonly status = 400;
}

const BUTTONS: Record<PointerButton, number> = { left: 1, middle: 2, right: 4 };
const WHEEL: Record<ScrollDirection, number> = { up: 8, down: 16, left: 32, right: 64 };
const MODIFIERS: Record<Modifier, number> = {
	ctrl: 0xffe3,
	shift: 0xffe1,
	alt: 0xffe9,
	super: 0xffeb
};
const NAMED_KEYS: Record<string, number> = {
	return: 0xff0d,
	enter: 0xff0d,
	escape: 0xff1b,
	tab: 0xff09,
	backspace: 0xff08,
	delete: 0xffff,
	insert: 0xff63,
	home: 0xff50,
	end: 0xff57,
	page_up: 0xff55,
	page_down: 0xff56,
	left: 0xff51,
	up: 0xff52,
	right: 0xff53,
	down: 0xff54,
	space: 0x20,
	...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0xffbe + i]))
};
const ACTION_KEYS: Record<DisplayAction['type'], string[]> = {
	move: ['x', 'y'],
	hold: ['x', 'y', 'button'],
	click: ['x', 'y', 'button', 'count'],
	drag: ['x', 'y', 'to_x', 'to_y', 'button'],
	scroll: ['x', 'y', 'direction', 'amount'],
	type: ['text'],
	key: ['key', 'modifiers'],
	wait: ['ms']
};

/** Names of the keys that `key` accepts in addition to one printable character. */
export const KEY_NAMES = Object.keys(NAMED_KEYS);

/** Read an object with only the known keys for its action type. */
function actionObject(value: unknown, index: number): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new DisplayInputError(`actions[${index}] must be an object`);
	const object = value as Record<string, unknown>;
	const type = object.type;
	if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(ACTION_KEYS, type))
		throw new DisplayInputError(
			`actions[${index}].type must be one of ${Object.keys(ACTION_KEYS).join(', ')}`
		);
	const allowed = ACTION_KEYS[type as DisplayAction['type']];
	const unknown = Object.keys(object).filter((key) => key !== 'type' && !allowed.includes(key));
	if (unknown.length)
		throw new DisplayInputError(`actions[${index}] has unknown fields: ${unknown.join(', ')}`);
	return object;
}

/** Read a non-negative integer field with an upper limit. */
function whole(object: Record<string, unknown>, key: string, where: string, max: number): number {
	const value = object[key];
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max)
		throw new DisplayInputError(`${where}.${key} must be an integer from 0 to ${max}`);
	return value;
}

/** Read an optional field that must be one of the listed strings. */
function choice<T extends string>(
	object: Record<string, unknown>,
	key: string,
	where: string,
	options: readonly T[],
	fallback: T
): T {
	const value = object[key];
	if (value === undefined) return fallback;
	if (typeof value !== 'string' || !options.includes(value as T))
		throw new DisplayInputError(`${where}.${key} must be one of ${options.join(', ')}`);
	return value as T;
}

/** X keysym for one character: Latin-1 directly, other Unicode in the 0x01000000 range. */
export function keysymOf(character: string): number {
	const code = character.codePointAt(0) ?? 0;
	if (character === '\n') return NAMED_KEYS.return;
	if (character === '\t') return NAMED_KEYS.tab;
	if (code < 0x20 || (code >= 0x7f && code < 0xa0))
		throw new DisplayInputError('Text can contain no control characters except newline and tab');
	return code <= 0xff ? code : 0x01000000 | code;
}

/** Resolve a key name or one printable character to a keysym. */
function keysymOfKey(key: string, where: string): number {
	const named = NAMED_KEYS[key.toLowerCase()];
	if (named !== undefined) return named;
	if ([...key].length === 1) return keysymOf(key);
	throw new DisplayInputError(
		`${where}.key must be one character or one of ${KEY_NAMES.join(', ')}`
	);
}

/** Parse one action. */
function parseAction(value: unknown, index: number): DisplayAction {
	const object = actionObject(value, index);
	const where = `actions[${index}]`;
	const button = () =>
		choice(object, 'button', where, Object.keys(BUTTONS) as PointerButton[], 'left');
	const max = INPUT_LIMITS.coordinate;
	const point = () => ({ x: whole(object, 'x', where, max), y: whole(object, 'y', where, max) });
	switch (object.type as DisplayAction['type']) {
		case 'move':
			return { type: 'move', ...point() };
		case 'hold':
			return { type: 'hold', ...point(), button: button() };
		case 'click': {
			const count = object.count === undefined ? 1 : object.count;
			if (count !== 1 && count !== 2) throw new DisplayInputError(`${where}.count must be 1 or 2`);
			return {
				type: 'click',
				...point(),
				button: button(),
				count
			};
		}
		case 'drag':
			return {
				type: 'drag',
				...point(),
				toX: whole(object, 'to_x', where, max),
				toY: whole(object, 'to_y', where, max),
				button: button()
			};
		case 'scroll': {
			const directions = Object.keys(WHEEL) as ScrollDirection[];
			const amount =
				object.amount === undefined ? 1 : whole(object, 'amount', where, INPUT_LIMITS.scrollAmount);
			if (amount < 1) throw new DisplayInputError(`${where}.amount must be at least 1`);
			return {
				type: 'scroll',
				...point(),
				direction: choice(object, 'direction', where, directions, 'down'),
				amount
			};
		}
		case 'type': {
			const text = object.text;
			if (typeof text !== 'string' || !text || [...text].length > INPUT_LIMITS.textLength)
				throw new DisplayInputError(
					`${where}.text must be 1 to ${INPUT_LIMITS.textLength} characters`
				);
			for (const character of text) keysymOf(character);
			return { type: 'type', text };
		}
		case 'key': {
			const key = object.key;
			if (typeof key !== 'string' || !key) throw new DisplayInputError(`${where}.key is required`);
			const list = object.modifiers === undefined ? [] : object.modifiers;
			const names = Object.keys(MODIFIERS) as Modifier[];
			if (
				!Array.isArray(list) ||
				list.some((item) => !names.includes(item)) ||
				new Set(list).size !== list.length
			)
				throw new DisplayInputError(
					`${where}.modifiers must list distinct values of ${names.join(', ')}`
				);
			return { type: 'key', key, keysym: keysymOfKey(key, where), modifiers: list as Modifier[] };
		}
		case 'wait':
			return { type: 'wait', ms: whole(object, 'ms', where, INPUT_LIMITS.waitMs) };
	}
}

/** Parse the `actions` argument: 1 to 20 actions with a total wait limit. */
export function parseActions(value: unknown): DisplayAction[] {
	if (!Array.isArray(value) || !value.length || value.length > INPUT_LIMITS.actions)
		throw new DisplayInputError(`actions must list 1 to ${INPUT_LIMITS.actions} actions`);
	const actions = value.map(parseAction);
	if (actions.slice(0, -1).some((action) => action.type === 'hold'))
		throw new DisplayInputError('hold must be the final action');
	const waited = actions.reduce((sum, action) => sum + (action.type === 'wait' ? action.ms : 0), 0);
	if (waited > INPUT_LIMITS.totalWaitMs)
		throw new DisplayInputError(`wait actions can total at most ${INPUT_LIMITS.totalWaitMs} ms`);
	return actions;
}

/** Parse an optional crop region. Bounds are checked after the handshake. */
export function parseCrop(value: unknown): Crop | undefined {
	if (value === undefined) return undefined;
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new DisplayInputError('crop must be an object with x, y, width and height');
	const object = value as Record<string, unknown>;
	const unknown = Object.keys(object).filter((key) => !['x', 'y', 'width', 'height'].includes(key));
	if (unknown.length) throw new DisplayInputError(`crop has unknown fields: ${unknown.join(', ')}`);
	const max = INPUT_LIMITS.coordinate;
	const crop = {
		x: whole(object, 'x', 'crop', max),
		y: whole(object, 'y', 'crop', max),
		width: whole(object, 'width', 'crop', max),
		height: whole(object, 'height', 'crop', max)
	};
	if (!crop.width || !crop.height)
		throw new DisplayInputError('crop width and height must be at least 1');
	return crop;
}

/** Refuse a crop region or any action position outside the display. */
export function checkBounds(
	width: number,
	height: number,
	actions: DisplayAction[] = [],
	crop?: Crop
): void {
	const inside = (x: number, y: number) => x < width && y < height;
	if (crop && (crop.x + crop.width > width || crop.y + crop.height > height))
		throw new DisplayInputError(`crop must fit inside the ${width} x ${height} display`);
	for (const [index, action] of actions.entries()) {
		const points =
			action.type === 'drag'
				? [
						[action.x, action.y],
						[action.toX, action.toY]
					]
				: 'x' in action
					? [[action.x, action.y]]
					: [];
		if (points.some(([x, y]) => !inside(x, y)))
			throw new DisplayInputError(
				`actions[${index}] is outside the display: use x 0 to ${width - 1} and y 0 to ${height - 1}`
			);
	}
}

/** RFB PointerEvent: type 5, button mask, x, y. */
function pointer(mask: number, x: number, y: number): Buffer {
	const message = Buffer.alloc(6);
	message[0] = 5;
	message[1] = mask;
	message.writeUInt16BE(x, 2);
	message.writeUInt16BE(y, 4);
	return message;
}

/** RFB KeyEvent: type 4, down flag, two padding bytes, keysym. */
function key(down: boolean, keysym: number): Buffer {
	const message = Buffer.alloc(8);
	message[0] = 4;
	message[1] = down ? 1 : 0;
	message.writeUInt32BE(keysym >>> 0, 4);
	return message;
}

/** Encode actions as RFB client messages and waits. Every press has a matching release. */
export function encodeActions(actions: DisplayAction[], holdFinalDrag = false): EncodedInput {
	if (holdFinalDrag && actions.at(-1)?.type !== 'drag')
		throw new DisplayInputError('capture_while_dragging requires a final drag action');
	const steps: InputStep[] = [];
	let last: [number, number] | undefined;
	const tap = (keysym: number) => steps.push(key(true, keysym), key(false, keysym));
	for (const [index, action] of actions.entries()) {
		switch (action.type) {
			case 'move':
				steps.push(pointer(0, action.x, action.y));
				last = [action.x, action.y];
				break;
			case 'click': {
				const { x, y } = action;
				steps.push(pointer(0, x, y));
				for (let i = 0; i < action.count; i++)
					steps.push(
						pointer(BUTTONS[action.button], x, y),
						PRESS_GAP_MS,
						pointer(0, x, y),
						PRESS_GAP_MS
					);
				last = [x, y];
				break;
			}
			case 'hold': {
				const { x, y, button } = action;
				steps.push(pointer(0, x, y), pointer(BUTTONS[button], x, y), PRESS_GAP_MS);
				last = [x, y];
				break;
			}
			case 'drag': {
				const mask = BUTTONS[action.button];
				steps.push(pointer(0, action.x, action.y), pointer(mask, action.x, action.y), PRESS_GAP_MS);
				// Interpolate, so toolkits that need motion events start and follow the drag.
				for (let step = 1; step <= DRAG_STEPS; step++) {
					const x = Math.round(action.x + ((action.toX - action.x) * step) / DRAG_STEPS);
					const y = Math.round(action.y + ((action.toY - action.y) * step) / DRAG_STEPS);
					steps.push(pointer(mask, x, y), DRAG_STEP_MS);
				}
				if (!holdFinalDrag || index !== actions.length - 1)
					steps.push(pointer(0, action.toX, action.toY));
				last = [action.toX, action.toY];
				break;
			}
			case 'scroll': {
				const { x, y } = action;
				steps.push(pointer(0, x, y));
				// RFB reports one wheel step as a press and release of a wheel button.
				for (let i = 0; i < action.amount; i++)
					steps.push(pointer(WHEEL[action.direction], x, y), pointer(0, x, y));
				last = [x, y];
				break;
			}
			case 'type':
				for (const character of action.text) tap(keysymOf(character));
				break;
			case 'key':
				for (const modifier of action.modifiers) steps.push(key(true, MODIFIERS[modifier]));
				tap(action.keysym);
				for (const modifier of [...action.modifiers].reverse())
					steps.push(key(false, MODIFIERS[modifier]));
				break;
			case 'wait':
				steps.push(action.ms);
				break;
		}
	}
	const release = Buffer.concat([
		...(last ? [pointer(0, last[0], last[1])] : []),
		...Object.values(MODIFIERS).map((keysym) => key(false, keysym))
	]);
	return { steps, release };
}

/** Audit text for actions. Typed text is recorded by length only. */
export function summarizeActions(actions: DisplayAction[]): string {
	const parts = actions.map((action) => {
		switch (action.type) {
			case 'move':
				return `move ${action.x},${action.y}`;
			case 'click':
				return `${action.count === 2 ? 'double-' : ''}click ${action.button} ${action.x},${action.y}`;
			case 'drag':
				return `drag ${action.button} ${action.x},${action.y} to ${action.toX},${action.toY}`;
			case 'hold':
				return `hold ${action.button} ${action.x},${action.y}`;
			case 'scroll':
				return `scroll ${action.direction} ${action.amount} at ${action.x},${action.y}`;
			case 'type':
				return `type ${[...action.text].length} characters`;
			case 'key':
				return `key ${[...action.modifiers, action.key.length === 1 ? 'character' : action.key.toLowerCase()].join('+')}`;
			case 'wait':
				return `wait ${action.ms} ms`;
		}
	});
	const summary = parts.join('; ');
	return summary.length > 400 ? `${summary.slice(0, 397)}...` : summary;
}

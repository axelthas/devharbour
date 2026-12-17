/**
 * Display input regressions: action parsing and limits, RFB encoding, and one shared session
 * against a local fake RFB 3.8 server. The fake server records every client message, so the
 * tests prove that no input is sent before authorization or outside the display.
 * Run: node --experimental-strip-types --test scripts/tests/display-input.test.mjs
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { loadBrain } from './brain-harness.mjs';

const WIDTH = 8;
const HEIGHT = 4;
let brain;
before(async () => {
	brain = await loadBrain();
});
after(() => brain.cleanup());

/** Client message sizes after the handshake, by message type. */
const CLIENT_SIZES = { 0: 20, 3: 10, 4: 8, 5: 6 };

/**
 * Start a fake RFB server. It sends a bell and clipboard text before each update, so the
 * client must skip them. `messages` records each client message as { type, bytes }.
 */
async function fakeRfb(t, { failFrame = false } = {}) {
	const messages = [];
	let reportRelease;
	const afterFrameRelease = new Promise((resolve) => (reportRelease = resolve));
	const server = net.createServer((socket) => {
		let buffer = Buffer.alloc(0);
		let phase = 'version';
		socket.write('RFB 003.008\n');
		socket.on('data', (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			for (;;) {
				if (phase === 'version' && buffer.length >= 12) {
					buffer = buffer.subarray(12);
					socket.write(Buffer.from([1, 1]));
					phase = 'security';
				} else if (phase === 'security' && buffer.length >= 1) {
					buffer = buffer.subarray(1);
					socket.write(Buffer.alloc(4));
					phase = 'init';
				} else if (phase === 'init' && buffer.length >= 1) {
					messages.push({ type: 'shared', bytes: buffer.subarray(0, 1) });
					buffer = buffer.subarray(1);
					const init = Buffer.alloc(24 + 4);
					init.writeUInt16BE(WIDTH, 0);
					init.writeUInt16BE(HEIGHT, 2);
					init.writeUInt32BE(4, 20);
					init.write('test', 24);
					socket.write(init);
					phase = 'messages';
				} else if (phase === 'messages' && buffer.length >= 1) {
					const type = buffer[0];
					const size =
						type === 2
							? buffer.length >= 4
								? 4 + 4 * buffer.readUInt16BE(2)
								: Infinity
							: CLIENT_SIZES[type];
					if (size === undefined) throw new Error(`Unexpected client message ${type}`);
					if (buffer.length < size) return;
					messages.push({ type, bytes: Buffer.from(buffer.subarray(0, size)) });
					buffer = buffer.subarray(size);
					if (type === 3) {
						if (failFrame) socket.write(Buffer.from([255]));
						else sendUpdate(socket, messages.at(-1).bytes);
					}
					if (type === 5 && messages.at(-1).bytes[1] === 0 && messages.some((m) => m.type === 3))
						reportRelease(messages.at(-1));
				} else return;
			}
		});
		socket.on('error', () => {});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	return { port: server.address().port, messages, afterFrameRelease };
}

/** Send a bell, clipboard text, then one raw rectangle where each pixel's red byte is x+10y. */
function sendUpdate(socket, request) {
	const x0 = request.readUInt16BE(2);
	const y0 = request.readUInt16BE(4);
	const width = request.readUInt16BE(6);
	const height = request.readUInt16BE(8);
	const clip = Buffer.from('copied');
	const cut = Buffer.alloc(8);
	cut[0] = 3;
	cut.writeUInt32BE(clip.length, 4);
	const header = Buffer.alloc(16);
	header.writeUInt16BE(1, 2);
	header.writeUInt16BE(x0, 4);
	header.writeUInt16BE(y0, 6);
	header.writeUInt16BE(width, 8);
	header.writeUInt16BE(height, 10);
	const pixels = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) pixels[(y * width + x) * 4] = x0 + x + 10 * (y0 + y);
	socket.write(Buffer.concat([Buffer.from([2]), cut, clip, header, pixels]));
}

/** Run one capture session against the fake server. */
async function session(port, options = {}) {
	const socket = net.connect({ host: '127.0.0.1', port });
	try {
		return await brain.vnc.captureSession(socket, {
			signal: AbortSignal.timeout(5000),
			...options
		});
	} finally {
		socket.destroy();
	}
}

/** Input messages only: pointer (5) and key (4) events. */
const inputOf = (messages) => messages.filter((m) => m.type === 4 || m.type === 5);

test('actions are validated before any connection', () => {
	const { parseActions, parseCrop, DisplayInputError } = brain.displayInput;
	const refuse = (value, pattern) =>
		assert.throws(
			() => parseActions(value),
			(error) => error instanceof DisplayInputError && pattern.test(error.message)
		);
	refuse([], /1 to 20/);
	refuse(
		Array.from({ length: 21 }, () => ({ type: 'wait', ms: 0 })),
		/1 to 20/
	);
	refuse([{ type: 'click', x: 1 }], /y must be an integer/);
	refuse([{ type: 'click', x: 1, y: 1, extra: true }], /unknown fields: extra/);
	refuse([{ type: 'run', command: 'x' }], /type must be one of/);
	refuse([{ type: 'type', text: 'a\u0007b' }], /control characters/);
	refuse([{ type: 'type', text: 'x'.repeat(201) }], /1 to 200/);
	refuse([{ type: 'key', key: 'ctrl+alt+delete' }], /one character or one of/);
	refuse([{ type: 'key', key: 'a', modifiers: ['ctrl', 'ctrl'] }], /distinct/);
	refuse(
		Array.from({ length: 3 }, () => ({ type: 'wait', ms: 2000 })),
		/at most 5000 ms/
	);
	assert.deepEqual(parseActions([{ type: 'click', x: 3, y: 2 }]), [
		{ type: 'click', x: 3, y: 2, button: 'left', count: 1 }
	]);
	assert.throws(() => parseCrop({ x: 0, y: 0, width: 0, height: 1 }), /at least 1/);
	assert.equal(parseCrop(undefined), undefined);
});

test('keysyms follow X11: Latin-1 direct, Unicode offset, newline as Return', () => {
	const { keysymOf } = brain.displayInput;
	assert.equal(keysymOf('a'), 0x61);
	assert.equal(keysymOf('þ'), 0xfe);
	assert.equal(keysymOf('€'), 0x010020ac);
	assert.equal(keysymOf('\n'), 0xff0d);
	assert.equal(keysymOf('\t'), 0xff09);
});

test('encoding releases every press and every modifier', () => {
	const { encodeActions, parseActions } = brain.displayInput;
	const { steps, release } = encodeActions(
		parseActions([
			{ type: 'click', x: 5, y: 6, button: 'right' },
			{ type: 'key', key: 's', modifiers: ['ctrl', 'shift'] }
		])
	);
	const bytes = steps.filter((step) => Buffer.isBuffer(step)).map((step) => [...step]);
	assert.deepEqual(bytes, [
		[5, 0, 0, 5, 0, 6],
		[5, 4, 0, 5, 0, 6],
		[5, 0, 0, 5, 0, 6],
		[4, 1, 0, 0, 0, 0, 0xff, 0xe3],
		[4, 1, 0, 0, 0, 0, 0xff, 0xe1],
		[4, 1, 0, 0, 0, 0, 0, 0x73],
		[4, 0, 0, 0, 0, 0, 0, 0x73],
		[4, 0, 0, 0, 0, 0, 0xff, 0xe1],
		[4, 0, 0, 0, 0, 0, 0xff, 0xe3]
	]);
	// The final release: pointer up at the last position, then every modifier up.
	assert.deepEqual([...release.subarray(0, 6)], [5, 0, 0, 5, 0, 6]);
	assert.equal(release.length, 6 + 4 * 8);
});

test('a view-only capture sends no input and skips bell and clipboard messages', async (t) => {
	const { port, messages } = await fakeRfb(t);
	const { frame, display } = await session(port);
	assert.deepEqual(display, { width: WIDTH, height: HEIGHT });
	assert.equal(frame.pixels[(2 * WIDTH + 3) * 4], 23);
	assert.deepEqual(messages[0].bytes, Buffer.from([1]), 'shared session');
	assert.deepEqual(inputOf(messages), []);
});

test('input runs after authorization, before the frame request, and crops the result', async (t) => {
	const { port, messages } = await fakeRfb(t);
	const { parseActions } = brain.displayInput;
	let authorizedAt;
	const { frame } = await session(port, {
		crop: { x: 2, y: 1, width: 3, height: 2 },
		input: {
			actions: parseActions([
				{ type: 'click', x: 7, y: 3, count: 2 },
				{ type: 'type', text: 'Hi' }
			]),
			settleMs: 0,
			authorize: async () => {
				authorizedAt = messages.length;
			}
		}
	});
	assert.equal(inputOf(messages.slice(0, authorizedAt)).length, 0);
	const types = messages.map((m) => m.type);
	assert.ok(types.lastIndexOf(5) < types.indexOf(3), 'input precedes the frame request');
	const presses = inputOf(messages).filter((m) => m.type === 5 && m.bytes[1] === 1);
	assert.equal(presses.length, 2, 'double click');
	const keys = inputOf(messages).filter((m) => m.type === 4);
	assert.deepEqual(
		keys.slice(0, 4).map((m) => [m.bytes[1], m.bytes.readUInt32BE(4)]),
		[
			[1, 0x48],
			[0, 0x48],
			[1, 0x69],
			[0, 0x69]
		]
	);
	assert.deepEqual({ width: frame.width, height: frame.height }, { width: 3, height: 2 });
	assert.equal(frame.pixels[0], 12, 'crop origin is display pixel 2,1');
	assert.equal(frame.pixels[(1 * 3 + 2) * 4], 24);
});

test('out-of-display positions and refused authorization send no input', async (t) => {
	const { port, messages } = await fakeRfb(t);
	const { parseActions, DisplayInputError } = brain.displayInput;
	let asked = false;
	await assert.rejects(
		session(port, {
			input: {
				actions: parseActions([{ type: 'click', x: WIDTH, y: 0 }]),
				settleMs: 0,
				authorize: async () => {
					asked = true;
				}
			}
		}),
		(error) => error instanceof DisplayInputError && /x 0 to 7/.test(error.message)
	);
	assert.equal(asked, false);
	await assert.rejects(session(port, { crop: { x: 6, y: 0, width: 3, height: 1 } }), /fit inside/);
	const refusal = new Error('access ended');
	await assert.rejects(
		session(port, {
			input: {
				actions: parseActions([{ type: 'click', x: 1, y: 1 }]),
				settleMs: 0,
				authorize: async () => {
					throw refusal;
				}
			}
		}),
		(error) => error.reason === refusal
	);
	assert.deepEqual(inputOf(messages), []);
});

for (const [button, mask] of [
	[undefined, 1],
	['left', 1],
	['middle', 2],
	['right', 4]
]) {
	test(`drag uses ${button ?? 'the default'} button for every motion and releases at the endpoint`, () => {
		const { encodeActions, parseActions } = brain.displayInput;
		const actions = parseActions([
			{ type: 'drag', x: 1, y: 1, to_x: 6, to_y: 3, ...(button ? { button } : {}) }
		]);
		const { steps } = encodeActions(actions);
		const pointers = steps.filter((step) => Buffer.isBuffer(step) && step[0] === 5);
		assert.equal(pointers[0][1], 0);
		assert.ok(pointers.slice(1, -1).length > 1);
		assert.ok(pointers.slice(1, -1).every((step) => step[1] === mask));
		assert.deepEqual([...pointers.at(-1)], [5, 0, 0, 6, 0, 3]);
	});
}

test('drag rejects unsupported buttons', () => {
	assert.throws(
		() =>
			brain.displayInput.parseActions([
				{ type: 'drag', x: 1, y: 1, to_x: 6, to_y: 3, button: 'back' }
			]),
		/button/
	);
});

for (const [button, mask, failFrame] of [
	['left', 1, false],
	['middle', 2, false],
	['right', 4, false],
	['right', 4, true]
]) {
	test(
		`final ${button} drag stays held during frame request and releases after ${failFrame ? 'failure' : 'success'}`,
		{ timeout: 3000 },
		async (t) => {
			const { port, messages, afterFrameRelease } = await fakeRfb(t, { failFrame });
			const { parseActions } = brain.displayInput;
			const capture = session(port, {
				input: {
					actions: parseActions([{ type: 'drag', x: 1, y: 1, to_x: 6, to_y: 3, button }]),
					captureWhileDragging: true,
					settleMs: 0,
					authorize: async () => {}
				}
			});
			if (failFrame) await assert.rejects(capture, /Expected a VNC framebuffer update/);
			else await capture;
			const released = await afterFrameRelease;
			const frameAt = messages.findIndex((m) => m.type === 3);
			const beforeFrame = messages.slice(0, frameAt).filter((m) => m.type === 5);
			assert.deepEqual([...beforeFrame.at(-1).bytes], [5, mask, 0, 6, 0, 3]);
			assert.deepEqual([...released.bytes], [5, 0, 0, 6, 0, 3]);
		}
	);
}

for (const [button, mask, failFrame] of [
	['left', 1, false],
	['middle', 2, false],
	['right', 4, false],
	['right', 4, true]
]) {
	test(
		`stationary ${button} hold captures before release on ${failFrame ? 'failure' : 'success'}`,
		{ timeout: 3000 },
		async (t) => {
			const { port, messages, afterFrameRelease } = await fakeRfb(t, { failFrame });
			const capture = session(port, {
				input: {
					actions: brain.displayInput.parseActions([{ type: 'hold', x: 6, y: 3, button }]),
					settleMs: 25,
					authorize: async () => {}
				}
			});
			if (failFrame) await assert.rejects(capture, /Expected a VNC framebuffer update/);
			else await capture;
			const released = await afterFrameRelease;
			const frameAt = messages.findIndex((m) => m.type === 3);
			const pointers = messages.slice(0, frameAt).filter((m) => m.type === 5);
			assert.deepEqual(
				pointers.map(({ bytes }) => [...bytes]),
				[
					[5, 0, 0, 6, 0, 3],
					[5, mask, 0, 6, 0, 3]
				]
			);
			assert.deepEqual([...released.bytes], [5, 0, 0, 6, 0, 3]);
		}
	);
}

test('hold defaults to left and must be the final action', () => {
	const { parseActions } = brain.displayInput;
	const hold = { type: 'hold', x: 1, y: 2 };
	assert.equal(parseActions([hold])[0].button, 'left');
	assert.throws(
		() => parseActions([hold, { type: 'wait', ms: 25 }]),
		/hold must be the final action/
	);
});

test('recording requests repeated cropped frames on one read-only shared session', async (t) => {
	const { port, messages } = await fakeRfb(t);
	const socket = net.connect({ host: '127.0.0.1', port });
	const source = await brain.vnc.recordingFrameSession(socket, { x: 2, y: 1, width: 3, height: 2 });
	try {
		for (let i = 0; i < 2; i++) {
			const frame = await source.read();
			assert.equal(frame.width, 3);
			assert.equal(frame.height, 2);
			assert.deepEqual(
				[...frame.pixels].filter((_, i) => i % 4 === 0),
				[12, 13, 14, 22, 23, 24]
			);
		}
		assert.equal(messages.filter(({ type }) => type === 'shared').length, 1);
		assert.equal(messages.filter(({ type }) => type === 3).length, 2);
		assert.deepEqual(inputOf(messages), []);
	} finally {
		source.close();
	}
});

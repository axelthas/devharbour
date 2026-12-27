/**
 * Read one shared RFB 3.8 framebuffer and encode it as a JPEG. A capture is view-only. An
 * interaction first sends bounded pointer and key events in the same shared session, waits
 * for the display to settle, and then reads the frame.
 */
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ContainerInspectInfo } from 'dockerode';
import type { ScreenshotQuality } from '../screenshotQuality.js';
import {
	checkBounds,
	DisplayInputError,
	encodeActions,
	INPUT_LIMITS,
	type Crop,
	type DisplayAction
} from './displayInput.js';

const PRESETS = { compact: [960, 65], balanced: [1920, 85], native: [Infinity, 96] } as const;

export const VNC_PORT = 5904;
const MAX_PIXELS = 9_000_000;
const MAX_ACTIVE = 2;
const MAX_CUT_TEXT = 1_000_000;
const CAPTURE_MS = 10_000;
let active = 0;

export type Frame = { width: number; height: number; pixels: Buffer };
type Read = (size: number) => Promise<Buffer>;
type Session = { socket: net.Socket; read: Read; width: number; height: number };

export class ScreenshotError extends Error {
	readonly status: 409 | 429 | 502;
	constructor(message: string, status: 409 | 429 | 502) {
		super(message);
		this.status = status;
	}
}

/** Carries an authorization refusal through the capture error handling unchanged. */
class CaptureAbort extends Error {
	readonly reason: unknown;
	constructor(reason: unknown) {
		super('Capture stopped');
		this.reason = reason;
	}
}

/** Input to send before the frame is read. */
export interface DisplayInputPlan {
	actions: DisplayAction[];
	/** Wait after the last action, so the display can redraw. */
	settleMs: number;
	/** Keep the final drag button held until the frame is read. */
	captureWhileDragging?: boolean;
	/** Rechecks the operator's permission after the handshake and before any input. */
	authorize: () => Promise<void>;
}

export interface CaptureOptions {
	boost?: boolean;
	quality?: ScreenshotQuality;
	signal?: AbortSignal;
	crop?: Crop;
	input?: DisplayInputPlan;
}

/** One encoded capture with the geometry that maps image pixels to display pixels. */
export interface CapturedDisplay {
	image: Buffer;
	display: { width: number; height: number };
	/** The captured region in display pixels. */
	region: Crop;
	/** The encoded image size after the quality preset. */
	imageSize: { width: number; height: number };
}

/** Resolve the fixed port from Docker metadata, not a caller-supplied address or DNS name. */
function endpoint(info: ContainerInspectInfo): string {
	const mode = info.HostConfig?.NetworkMode ?? '';
	const labels = info.Config?.Labels ?? {};
	if (!info.State?.Running) throw new ScreenshotError('Container is not running.', 409);
	if (
		mode === 'host' ||
		mode === 'none' ||
		mode.startsWith('container:') ||
		labels['devharbour.artifact.role'] ||
		labels['devharbour.editor']
	)
		throw new ScreenshotError('This container does not support screenshot capture.', 409);
	const port = `${VNC_PORT}/tcp`;
	if (
		!Object.prototype.hasOwnProperty.call(info.Config?.ExposedPorts ?? {}, port) &&
		!Object.prototype.hasOwnProperty.call(info.NetworkSettings?.Ports ?? {}, port)
	)
		throw new ScreenshotError('This container does not declare TCP port 5904.', 409);
	const address = Object.values(info.NetworkSettings?.Networks ?? {})
		.map((network) => network.IPAddress)
		.find(
			(ip) =>
				net.isIPv4(ip) && !/^(?:0\.|127\.|169\.254\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/.test(ip)
		);
	if (!address) throw new ScreenshotError('This container has no usable Docker IPv4 address.', 409);
	return address;
}

/** Derive display permissions for a regular operator grant, without opening a socket. */
export function displayGrantPermissions(info: ContainerInspectInfo) {
	try {
		endpoint(info);
		return { allowScreenshot: true, allowInput: true } as const;
	} catch (cause) {
		if (cause instanceof ScreenshotError) return {};
		throw cause;
	}
}

/** Read exactly the requested number of bytes, including across TCP chunk boundaries. */
function reader(socket: net.Socket): Read {
	const chunks = socket[Symbol.asyncIterator]();
	let pending: Buffer = Buffer.alloc(0);
	return async (size: number): Promise<Buffer> => {
		const result = Buffer.allocUnsafe(size);
		for (let offset = 0; offset < size; ) {
			if (!pending.length) {
				const next = await chunks.next();
				if (next.done) throw new Error('VNC connection closed before a complete frame');
				pending = next.value;
			}
			const count = Math.min(pending.length, size - offset);
			pending.copy(result, offset, 0, count);
			pending = pending.subarray(count);
			offset += count;
		}
		return result;
	};
}

/** Negotiate security type None and a shared session, then set RGBX raw pixels. */
async function handshake(socket: net.Socket): Promise<Session> {
	const read = reader(socket);
	if ((await read(12)).toString('ascii') !== 'RFB 003.008\n')
		throw new Error('Unsupported RFB version');
	socket.write('RFB 003.008\n');
	const count = (await read(1))[0];
	if (!(await read(count)).includes(1)) throw new Error('VNC security type None is not offered');
	socket.write(Buffer.from([1]));
	if ((await read(4)).readUInt32BE() !== 0) throw new Error('VNC security negotiation failed');
	socket.write(Buffer.from([1])); // Shared session: other viewers stay connected.
	const init = await read(24);
	const width = init.readUInt16BE(0);
	const height = init.readUInt16BE(2);
	const nameSize = init.readUInt32BE(20);
	if (!width || !height || width * height > MAX_PIXELS || nameSize > 4096)
		throw new Error('VNC frame exceeds size limits');
	await read(nameSize);
	// Little-endian, 32 bpp, 24-bit true colour. The least-significant byte is red.
	socket.write(Buffer.from([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]));
	socket.write(Buffer.from([2, 0, 0, 1, 0, 0, 0, 0])); // Raw rectangles only.
	return { socket, read, width, height };
}

/** Discard server messages other than a framebuffer update: the bell and clipboard text. */
async function nextUpdate(read: Read): Promise<void> {
	for (;;) {
		const message = (await read(1))[0];
		if (message === 0) return;
		if (message === 2) continue;
		if (message === 3) {
			const size = (await read(7)).readUInt32BE(3);
			if (size > MAX_CUT_TEXT) throw new Error('VNC clipboard text exceeds the size limit');
			await read(size);
			continue;
		}
		throw new Error('Expected a VNC framebuffer update');
	}
}

/** Request one full, non-incremental frame and read its raw rectangles. */
async function readFrame(
	{ socket, read, width, height }: Session,
	region: Crop = { x: 0, y: 0, width, height }
): Promise<Frame> {
	const request = Buffer.alloc(10);
	request[0] = 3;
	request.writeUInt16BE(region.x, 2);
	request.writeUInt16BE(region.y, 4);
	request.writeUInt16BE(region.width, 6);
	request.writeUInt16BE(region.height, 8);
	socket.write(request);
	await nextUpdate(read);
	const rectangles = (await read(3)).readUInt16BE(1);
	if (!rectangles || rectangles > 4096) throw new Error('Invalid VNC rectangle count');
	const pixels = Buffer.alloc(region.width * region.height * 4);
	let remaining = region.width * region.height;
	for (let i = 0; i < rectangles; i++) {
		const header = await read(12);
		const x = header.readUInt16BE(0);
		const y = header.readUInt16BE(2);
		const w = header.readUInt16BE(4);
		const h = header.readUInt16BE(6);
		if (
			!w ||
			!h ||
			x < region.x ||
			x + w > region.x + region.width ||
			y < region.y ||
			y + h > region.y + region.height ||
			w * h > remaining ||
			header.readInt32BE(8) !== 0
		)
			throw new Error('Invalid VNC rectangle');
		remaining -= w * h;
		for (let row = 0; row < h; row++) {
			(await read(w * 4)).copy(pixels, ((y - region.y + row) * region.width + x - region.x) * 4);
		}
	}
	if (remaining) throw new Error('VNC returned an incomplete frame');
	return { width: region.width, height: region.height, pixels };
}

/** Flush the release before the caller closes the socket. A closed peer cannot receive it. */
async function releaseInput(socket: net.Socket, release: Buffer): Promise<void> {
	if (socket.writable && !socket.destroyed)
		await new Promise<void>((resolve) => socket.write(release, () => resolve()));
}

/** Send input and read a frame, releasing held input also when the frame read fails. */
async function sendInputAndReadFrame(
	session: Session,
	plan: DisplayInputPlan,
	signal: AbortSignal
) {
	const { steps, release } = encodeActions(plan.actions, plan.captureWhileDragging);
	const captureWhilePressed = plan.captureWhileDragging || plan.actions.at(-1)?.type === 'hold';
	let released = false;
	try {
		for (const step of steps) {
			signal.throwIfAborted();
			if (typeof step === 'number') await sleep(step, undefined, { signal });
			else session.socket.write(step);
		}
		if (!captureWhilePressed) {
			await releaseInput(session.socket, release);
			released = true;
		}
		await sleep(plan.settleMs, undefined, { signal });
		return await readFrame(session);
	} finally {
		if (!released) await releaseInput(session.socket, release);
	}
}

/**
 * Run one session on a connected socket: handshake, bounds check, optional authorized input,
 * then one frame. Exported for protocol tests with a local fake RFB server.
 */
export async function captureSession(
	socket: net.Socket,
	options: { crop?: Crop; input?: DisplayInputPlan; signal: AbortSignal }
): Promise<{ frame: Frame; display: { width: number; height: number } }> {
	const session = await handshake(socket);
	checkBounds(session.width, session.height, options.input?.actions, options.crop);
	if (options.input) {
		try {
			await options.input.authorize();
		} catch (cause) {
			throw new CaptureAbort(cause);
		}
	}
	const full = options.input
		? await sendInputAndReadFrame(session, options.input, options.signal)
		: await readFrame(session);
	const display = { width: session.width, height: session.height };
	return { frame: options.crop ? cropFrame(full, options.crop) : full, display };
}

/** Capture with a wall-clock deadline, including the connection, input and handshake. */
async function capture(host: string, options: CaptureOptions) {
	const input = options.input;
	const budget = input
		? CAPTURE_MS + INPUT_LIMITS.totalWaitMs + INPUT_LIMITS.settleMs + input.actions.length * 600
		: CAPTURE_MS;
	const deadline = AbortSignal.timeout(budget);
	const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
	const socket = net.connect({ host, port: VNC_PORT, signal });
	try {
		return await captureSession(socket, { crop: options.crop, input, signal });
	} finally {
		socket.destroy();
	}
}

/** Copy one region of a frame. The region is already inside the frame. */
function cropFrame(frame: Frame, crop: Crop): Frame {
	const pixels = Buffer.alloc(crop.width * crop.height * 4);
	for (let row = 0; row < crop.height; row++) {
		const start = ((crop.y + row) * frame.width + crop.x) * 4;
		frame.pixels.copy(pixels, row * crop.width * 4, start, start + crop.width * 4);
	}
	return { width: crop.width, height: crop.height, pixels };
}

/** Preserve bright thin lines when downsampling; optionally brighten dark displays. */
function scaleFrame(frame: Frame, maxWidth: number, boost: boolean): Frame {
	const factor = Math.max(1, Math.ceil(Math.max(frame.width, frame.height) / maxWidth));
	const width = Math.ceil(frame.width / factor);
	const height = Math.ceil(frame.height / factor);
	const pixels = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			let best = -1;
			let source = 0;
			for (let j = y * factor; j < Math.min(frame.height, (y + 1) * factor); j++) {
				for (let i = x * factor; i < Math.min(frame.width, (x + 1) * factor); i++) {
					const n = (j * frame.width + i) * 4;
					const light = frame.pixels[n] + frame.pixels[n + 1] + frame.pixels[n + 2];
					if (light > best) {
						best = light;
						source = n;
					}
				}
			}
			const out = (y * width + x) * 4;
			for (let channel = 0; channel < 3; channel++) {
				const value = frame.pixels[source + channel];
				pixels[out + channel] = boost ? Math.min(255, Math.round(value * 1.7)) : value;
			}
			pixels[out + 3] = 255;
		}
	}
	return { width, height, pixels };
}

/** Scale one RGBX frame with a quality preset and encode it as a JPEG. */
export async function encodeFrame(
	frame: Frame,
	options: { quality?: ScreenshotQuality; boost?: boolean } = {}
): Promise<{ image: Buffer; imageSize: { width: number; height: number } }> {
	const { default: jpeg } = await import('jpeg-js');
	const [maxEdge, jpegQuality] = PRESETS[options.quality ?? 'balanced'];
	const scaled =
		maxEdge === Infinity && !options.boost
			? frame
			: scaleFrame(frame, maxEdge, options.boost ?? false);
	const image = jpeg.encode(
		{ data: scaled.pixels, width: scaled.width, height: scaled.height },
		jpegQuality
	).data;
	return { image, imageSize: { width: scaled.width, height: scaled.height } };
}

/**
 * Capture only the declared display on an already authorized container. Keep no screenshot
 * on disk. Input and crop refusals keep their own errors; other failures become one 502.
 */
export async function captureDisplay(
	info: ContainerInspectInfo,
	options: CaptureOptions = {}
): Promise<CapturedDisplay> {
	const host = endpoint(info);
	if (active >= MAX_ACTIVE)
		throw new ScreenshotError('Screenshot capture is busy. Try again.', 429);
	active++;
	try {
		const { frame, display } = await capture(host, options);
		return {
			...(await encodeFrame(frame, options)),
			display,
			region: options.crop ?? { x: 0, y: 0, ...display }
		};
	} catch (cause) {
		if (cause instanceof CaptureAbort) throw cause.reason;
		if (cause instanceof DisplayInputError) throw cause;
		throw new ScreenshotError(
			'Could not capture a shared VNC 3.8 frame on TCP port 5904. Check that the display is reachable and accepts connections without a password.',
			502
		);
	} finally {
		active--;
	}
}

/** Capture the full display as a JPEG for the operator viewer. */
export async function containerScreenshot(
	info: ContainerInspectInfo,
	options: { boost?: boolean; quality?: ScreenshotQuality; signal?: AbortSignal } = {}
): Promise<Buffer> {
	return (await captureDisplay(info, options)).image;
}

/** Open one shared, read-only session and bound each network idle period. */
export async function openRecordingFrames(
	info: ContainerInspectInfo,
	crop: Crop | undefined,
	signal: AbortSignal
) {
	const host = endpoint(info);
	signal.throwIfAborted();
	return recordingFrameSession(net.connect({ host, port: VNC_PORT, signal }), crop);
}

/** Negotiate an already connected recording socket; exported for read-only protocol tests. */
export async function recordingFrameSession(socket: net.Socket, crop?: Crop) {
	// The async reader consumes socket errors; this also covers aborts between reads.
	socket.on('error', () => {});
	socket.setTimeout(CAPTURE_MS, () => socket.destroy(new Error('VNC recording read timed out')));
	try {
		const session = await handshake(socket);
		checkBounds(session.width, session.height, undefined, crop);
		const region = crop ?? { x: 0, y: 0, width: session.width, height: session.height };
		if (region.width < 2 || region.height < 2)
			throw new DisplayInputError('A recording region must be at least 2 by 2 pixels.');
		return { read: () => readFrame(session, region), close: () => socket.destroy() };
	} catch (cause) {
		socket.destroy();
		throw cause;
	}
}

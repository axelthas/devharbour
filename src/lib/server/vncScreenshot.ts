/** Read one shared, view-only RFB 3.8 framebuffer and encode it as a JPEG. */
import net from 'node:net';
import type { ContainerInspectInfo } from 'dockerode';
import type { ScreenshotQuality } from '../screenshotQuality.js';

const PRESETS = { compact: [960, 65], balanced: [1920, 85], native: [Infinity, 96] } as const;

export const VNC_PORT = 5904;
const MAX_PIXELS = 9_000_000;
const MAX_ACTIVE = 2;
let active = 0;

type Frame = { width: number; height: number; pixels: Buffer };

export class ScreenshotError extends Error {
	readonly status: 409 | 429 | 502;
	constructor(message: string, status: 409 | 429 | 502) {
		super(message);
		this.status = status;
	}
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

/** Read exactly the requested number of bytes, including across TCP chunk boundaries. */
function reader(socket: net.Socket) {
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

/** Negotiate shared mode, then request an uncompressed frame with RGBX byte order. */
async function readFrame(socket: net.Socket): Promise<Frame> {
	const read = reader(socket);
	if ((await read(12)).toString('ascii') !== 'RFB 003.008\n')
		throw new Error('Unsupported RFB version');
	socket.write('RFB 003.008\n');
	const count = (await read(1))[0];
	if (!(await read(count)).includes(1)) throw new Error('VNC security type None is not offered');
	socket.write(Buffer.from([1]));
	if ((await read(4)).readUInt32BE() !== 0) throw new Error('VNC security negotiation failed');
	socket.write(Buffer.from([1])); // Shared session; no keyboard, pointer, or clipboard messages.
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
	const request = Buffer.alloc(10);
	request[0] = 3;
	request.writeUInt16BE(width, 6);
	request.writeUInt16BE(height, 8);
	socket.write(request);
	let message = (await read(1))[0];
	while (message === 2) message = (await read(1))[0]; // Ignore the bell.
	if (message !== 0) throw new Error('Expected a VNC framebuffer update');
	const rectangles = (await read(3)).readUInt16BE(1);
	if (!rectangles || rectangles > 4096) throw new Error('Invalid VNC rectangle count');
	const pixels = Buffer.alloc(width * height * 4);
	let remaining = width * height;
	for (let i = 0; i < rectangles; i++) {
		const header = await read(12);
		const x = header.readUInt16BE(0);
		const y = header.readUInt16BE(2);
		const w = header.readUInt16BE(4);
		const h = header.readUInt16BE(6);
		if (
			!w ||
			!h ||
			x + w > width ||
			y + h > height ||
			w * h > remaining ||
			header.readInt32BE(8) !== 0
		)
			throw new Error('Invalid VNC rectangle');
		remaining -= w * h;
		for (let row = 0; row < h; row++) {
			(await read(w * 4)).copy(pixels, ((y + row) * width + x) * 4);
		}
	}
	if (remaining) throw new Error('VNC returned an incomplete frame');
	return { width, height, pixels };
}

/** Capture one frame with a wall-clock deadline, including the connection and handshake. */
async function capture(host: string, signal?: AbortSignal): Promise<Frame> {
	const deadline = AbortSignal.timeout(10_000);
	const socket = net.connect({
		host,
		port: VNC_PORT,
		signal: signal ? AbortSignal.any([signal, deadline]) : deadline
	});
	try {
		return await readFrame(socket);
	} finally {
		socket.destroy();
	}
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

/** Capture only the declared display on an already authorized container. Keep no screenshot on disk. */
export async function containerScreenshot(
	info: ContainerInspectInfo,
	options: { boost?: boolean; quality?: ScreenshotQuality; signal?: AbortSignal } = {}
) {
	const host = endpoint(info);
	if (active >= MAX_ACTIVE)
		throw new ScreenshotError('Screenshot capture is busy. Try again.', 429);
	active++;
	try {
		const frame = await capture(host, options.signal);
		const { default: jpeg } = await import('jpeg-js');
		const [maxEdge, jpegQuality] = PRESETS[options.quality ?? 'balanced'];
		const scaled =
			maxEdge === Infinity && !options.boost
				? frame
				: scaleFrame(frame, maxEdge, options.boost ?? false);
		return jpeg.encode(
			{ data: scaled.pixels, width: scaled.width, height: scaled.height },
			jpegQuality
		).data;
	} catch {
		throw new ScreenshotError(
			'Could not capture a shared VNC 3.8 frame on TCP port 5904. Check that the display is reachable and accepts connections without a password.',
			502
		);
	} finally {
		active--;
	}
}

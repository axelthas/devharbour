import net from 'node:net';
import zlib from 'node:zlib';
import * as jpeg from "jpeg-js";

/**
 * Capture a single frame from a VNC server (RFB 003.008) and return it
 * as raw RGBA pixel data. Uses security type None (1) and shared session.
 *
 * The connection is view-only: no input events are sent.
 */
export interface VncFrame {
	width: number;
	height: number;
	/** RGBA pixel data, row-major, 4 bytes per pixel. */
	pixels: Buffer;
}

export interface VncScreenshotOptions {
	/** VNC server hostname or IP. */
	host: string;
	/** VNC server port (default 5904). */
	port?: number;
	/** Timeout in milliseconds (default 10000). */
	timeoutMs?: number;
}

/**
 * Capture a screenshot from a VNC server.
 *
 * Connects with RFB 003.008, security type None, shared session, and
 * requests one full framebuffer update. Returns when the full frame
 * has been received or the timeout expires.
 */
export async function captureVncFrame(options: VncScreenshotOptions): Promise<VncFrame> {
	const { host, port = 5904, timeoutMs = 10_000 } = options;

	return new Promise((resolve, reject) => {
		const socket = net.connect({ host, port, timeout: timeoutMs });
		let buf = Buffer.alloc(0);
		let step = 0;
		let fbWidth = 0;
		let fbHeight = 0;
		let pixelFormat: Buffer;
		let pixels: Buffer;
		let bytesPerPixel = 4;
		let receivedBytes = 0;
		let totalBytes = 0;

		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error(`VNC screenshot timed out after ${timeoutMs}ms`));
		}, timeoutMs);

		function cleanup() {
			clearTimeout(timer);
			socket.destroy();
		}

		socket.on('error', (err) => {
			cleanup();
			reject(err);
		});

		socket.on('data', (chunk) => {
			buf = Buffer.concat([buf, chunk]);
			process();
		});

		function consume(n: number): Buffer {
			const slice = buf.subarray(0, n);
			buf = buf.subarray(n);
			return slice;
		}

		function process(): void {
			// Step 0: Read the server version string (12 bytes).
			if (step === 0 && buf.length >= 12) {
				consume(12);
				socket.write('RFB 003.008\n');
				step = 1;
			}

			// Step 1: Read the security type count and types.
			if (step === 1 && buf.length >= 1) {
				const count = buf[0];
				if (buf.length < 1 + count) return;
				const types = [...consume(1 + count).subarray(1)];
				if (!types.includes(1)) {
					cleanup();
					reject(new Error('VNC server does not support None authentication'));
					return;
				}
				// Select security type None.
				socket.write(Buffer.from([1]));
				step = 2;
			}

			// Step 2: Read SecurityResult (4 bytes).
			if (step === 2 && buf.length >= 4) {
				const result = consume(4).readUInt32BE(0);
				if (result !== 0) {
					cleanup();
					reject(new Error(`VNC security failed with code ${result}`));
					return;
				}
				// Send ClientInit: shared=1 (view-only, shared session).
				socket.write(Buffer.from([1]));
				step = 3;
			}

			// Step 3: Read ServerInit (24 bytes + name).
			if (step === 3 && buf.length >= 24) {
				const nameLen = buf.readUInt32BE(20);
				if (buf.length < 24 + nameLen) return;
				fbWidth = buf.readUInt16BE(0);
				fbHeight = buf.readUInt16BE(2);
				pixelFormat = buf.subarray(4, 20);
				bytesPerPixel = pixelFormat[3] / 8;
				consume(24 + nameLen);

				totalBytes = fbWidth * fbHeight * bytesPerPixel;
				pixels = Buffer.alloc(totalBytes);
				receivedBytes = 0;

				// Set pixel format to 32-bit RGBA for consistency.
				const setPixelFormat = Buffer.alloc(20);
				setPixelFormat[0] = 0; // SetPixelFormat message type
				// Pixel format at offset 4:
				setPixelFormat[4] = 32; // bits-per-pixel
				setPixelFormat[5] = 24; // depth
				setPixelFormat[6] = 0; // big-endian
				setPixelFormat[7] = 1; // true-colour
				setPixelFormat.writeUInt16BE(255, 8); // red-max
				setPixelFormat.writeUInt16BE(255, 10); // green-max
				setPixelFormat.writeUInt16BE(255, 12); // blue-max
				setPixelFormat[14] = 16; // red-shift
				setPixelFormat[15] = 8; // green-shift
				setPixelFormat[16] = 0; // blue-shift
				socket.write(setPixelFormat);

				bytesPerPixel = 4;
				totalBytes = fbWidth * fbHeight * 4;
				pixels = Buffer.alloc(totalBytes);

				// Set encodings: Raw only.
				const setEncodings = Buffer.alloc(8);
				setEncodings[0] = 2; // SetEncodings message type
				setEncodings.writeUInt16BE(1, 2); // number of encodings
				setEncodings.writeInt32BE(0, 4); // Raw encoding
				socket.write(setEncodings);

				// Request a full framebuffer update.
				const fbUpdateReq = Buffer.alloc(10);
				fbUpdateReq[0] = 3; // FramebufferUpdateRequest
				fbUpdateReq[1] = 0; // incremental=0 (full)
				fbUpdateReq.writeUInt16BE(0, 2); // x
				fbUpdateReq.writeUInt16BE(0, 4); // y
				fbUpdateReq.writeUInt16BE(fbWidth, 6);
				fbUpdateReq.writeUInt16BE(fbHeight, 8);
				socket.write(fbUpdateReq);

				step = 4;
			}

			// Step 4: Read FramebufferUpdate rectangles.
			if (step === 4) {
				processFramebufferUpdate();
			}
		}

		let pendingRects = 0;
		let rectState: 'header' | 'pixels' = 'header';
		let rectX = 0;
		let rectY = 0;
		let rectW = 0;
		let rectH = 0;
		let rectBytesLeft = 0;

		function processFramebufferUpdate(): void {
			while (buf.length > 0) {
				if (pendingRects === 0) {
					// Expect a FramebufferUpdate message header (4 bytes).
					if (buf.length < 4) return;
					const msgType = buf[0];
					if (msgType !== 0) {
						// Skip non-update messages.
						if (msgType === 1 && buf.length >= 10) {
							// SetColourMapEntries.
							const n = buf.readUInt16BE(4);
							const skip = 6 + n * 6;
							if (buf.length < skip) return;
							consume(skip);
							continue;
						} else if (msgType === 2) {
							// Bell.
							consume(1);
							continue;
						} else if (msgType === 3 && buf.length >= 8) {
							// ServerCutText.
							const len = buf.readUInt32BE(4);
							const skip = 8 + len;
							if (buf.length < skip) return;
							consume(skip);
							continue;
						}
						return;
					}
					pendingRects = buf.readUInt16BE(2);
					consume(4);
					rectState = 'header';
					if (pendingRects === 0) {
						// Empty update: done.
						cleanup();
						resolve({ width: fbWidth, height: fbHeight, pixels });
						return;
					}
				}

				if (rectState === 'header') {
					if (buf.length < 12) return;
					rectX = buf.readUInt16BE(0);
					rectY = buf.readUInt16BE(2);
					rectW = buf.readUInt16BE(4);
					rectH = buf.readUInt16BE(6);
					const encoding = buf.readInt32BE(8);
					consume(12);

					if (encoding !== 0) {
						cleanup();
						reject(new Error(`Unsupported VNC encoding ${encoding}`));
						return;
					}

					rectBytesLeft = rectW * rectH * 4;
					rectState = 'pixels';
				}

				if (rectState === 'pixels') {
					const available = Math.min(buf.length, rectBytesLeft);
					if (available === 0) return;

					// Copy rectangle pixels into the framebuffer at the correct position.
					const done = rectW * rectH * 4 - rectBytesLeft;
					for (let i = 0; i < available; i++) {
						const pixelIndex = done + i;
						const px = Math.floor(pixelIndex / 4) % rectW;
						const py = Math.floor(pixelIndex / (rectW * 4));
						const fbOffset = ((rectY + py) * fbWidth + rectX + px) * 4 + (pixelIndex % 4);
						if (fbOffset < totalBytes) {
							pixels[fbOffset] = buf[i];
						}
					}

					consume(available);
					rectBytesLeft -= available;

					if (rectBytesLeft === 0) {
						pendingRects--;
						rectState = 'header';

						if (pendingRects === 0) {
							cleanup();
							resolve({ width: fbWidth, height: fbHeight, pixels });
							return;
						}
					}
				}
			}
		}
	});
}

/**
 * Encode a VNC frame as a JPEG buffer.
 *
 * Downscales by `scale` using a max filter (preserves thin bright lines),
 * then optionally applies a contrast boost for dark Polaris displays.
 */
export function encodeFrameAsJpeg(
	frame: VncFrame,
	options?: { scale?: number; quality?: number; contrastGain?: number; contrastFloor?: number }
): Buffer {
	// jpeg-js is imported at the top.
	

	const { scale = 1, quality = 55, contrastGain = 1, contrastFloor = 0 } = options ?? {};
	const { width: W, height: H, pixels: src } = frame;
	const ow = Math.floor(W / scale);
	const oh = Math.floor(H / scale);
	const data = Buffer.alloc(ow * oh * 4);

	for (let y = 0; y < oh; y++) {
		for (let x = 0; x < ow; x++) {
			let r = 0,
				g = 0,
				b = 0,
				best = -1;
			// Max filter: pick the brightest pixel in the downscale block.
			for (let dy = 0; dy < scale; dy++) {
				for (let dx = 0; dx < scale; dx++) {
					const i = ((y * scale + dy) * W + (x * scale + dx)) * 4;
					const l = src[i] + src[i + 1] + src[i + 2];
					if (l > best) {
						best = l;
						r = src[i];
						g = src[i + 1];
						b = src[i + 2];
					}
				}
			}

			// Contrast boost.
			const st = (v: number) =>
				Math.max(0, Math.min(255, Math.round((v - contrastFloor) * contrastGain)));
			const o = (y * ow + x) * 4;
			data[o] = st(r);
			data[o + 1] = st(g);
			data[o + 2] = st(b);
			data[o + 3] = 255;
		}
	}

	return jpeg.encode({ data, width: ow, height: oh }, quality).data;
}

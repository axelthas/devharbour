/**
 * Dedicated HTTP listener for the Brain MCP endpoint. It is separate from the dashboard
 * listener, so publishing it (for example with Tailscale Funnel) never exposes the dashboard
 * UI or its cookies. Only single-use transfer URLs omit bearer authentication.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import {
	DisplayRecordings,
	PUBLIC_RECORDING_ROUTE,
	publicRecordingOrigin,
	RECORDING_FILE_ROUTE,
	recordingScope
} from './recordings.js';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { pruneExpiredGrants } from './access.js';
import { handleMcpMessage, type JsonRpcResponse } from './mcp.js';
import { brainState } from './state.js';
import { UploadTickets, UPLOAD_ROUTE, uploadScope } from './uploads.js';
import { UploadError } from '../containerUpload.js';
import { BrainAccessError } from './access.js';
import {
	SCREENSHOT_FILE_ROUTE,
	PUBLIC_SCREENSHOT_ROUTE,
	publicScreenshotScope,
	screenshotPublicOrigin,
	ScreenshotFiles,
	screenshotFileScope,
	screenshotViews
} from './screenshotFiles.js';

export interface BrainSettings {
	token: string;
	port: number;
	publicUrl?: string;
	publicScreenshotLinks?: boolean;
	publicRecordingLinks?: boolean;
}

export const MCP_PATH = '/mcp';
export const MIN_TOKEN_LENGTH = 32;
const MAX_BODY_BYTES = 1_048_576;
const MAX_CONCURRENT_REQUESTS = 32;

/**
 * Read the opt-in configuration. No token: the endpoint is disabled. An invalid value fails
 * startup rather than running with a weak or missing credential.
 */
export function brainSettings(env: Record<string, string | undefined>): BrainSettings | null {
	const inline = env.BRAIN_MCP_TOKEN;
	const file = env.BRAIN_MCP_TOKEN_FILE;
	if (inline && file) throw new Error('Set BRAIN_MCP_TOKEN or BRAIN_MCP_TOKEN_FILE, not both');
	if (!inline && !file) return null;
	let token = inline ?? '';
	if (file) {
		if (!file.startsWith('/')) throw new Error('BRAIN_MCP_TOKEN_FILE must be an absolute path');
		token = readFileSync(file, 'utf8').replace(/\r?\n$/, '');
	}
	if (token.length < MIN_TOKEN_LENGTH || token.length > 512 || /\s/.test(token))
		throw new Error(
			`The Brain MCP token must be ${MIN_TOKEN_LENGTH} to 512 characters without whitespace`
		);
	const rawPort = env.BRAIN_MCP_PORT || '3100';
	const port = Number(rawPort);
	if (!/^\d{1,5}$/.test(rawPort) || port < 1 || port > 65535)
		throw new Error('BRAIN_MCP_PORT must be from 1 to 65535');
	const publicUrl = env.BRAIN_MCP_PUBLIC_URL || undefined;
	if (publicUrl) {
		let parsed: URL;
		try {
			parsed = new URL(publicUrl);
		} catch {
			throw new Error('BRAIN_MCP_PUBLIC_URL must be an absolute HTTPS URL');
		}
		if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
			throw new Error('BRAIN_MCP_PUBLIC_URL must be an HTTPS URL without credentials');
	}
	return {
		token,
		port,
		publicUrl,
		...(publicLinksConfigured(env.DEVHARBOUR_CONFIG, 'brain-public-screenshots')
			? { publicScreenshotLinks: true }
			: {}),
		...(publicLinksConfigured(env.DEVHARBOUR_CONFIG, 'brain-public-recordings')
			? { publicRecordingLinks: true }
			: {})
	};
}

/** Read the managed JSON setting at startup. Missing, unreadable or invalid config stays off. */
function publicLinksConfigured(path: string | undefined, setting: string): boolean {
	if (!path?.startsWith('/')) return false;
	try {
		const config = JSON.parse(readFileSync(path, 'utf8'));
		return config?.schemaVersion === 1 && config?.settings?.[setting] === true;
	} catch {
		return false;
	}
}

/** Compare fixed-length digests, so timing reveals neither content nor length. */
export function bearerMatches(header: string | undefined, token: string): boolean {
	const match = header ? /^Bearer ([^\s]+)$/i.exec(header) : null;
	if (!match) return false;
	const digest = (value: string) => createHash('sha256').update(value).digest();
	return timingSafeEqual(digest(match[1]), digest(token));
}

/** Write a JSON body, or an empty body when `body` is undefined. */
function send(
	response: ServerResponse,
	status: number,
	body?: unknown,
	headers: Record<string, string> = {}
): void {
	const payload = body === undefined ? undefined : JSON.stringify(body);
	response.writeHead(status, {
		'Cache-Control': 'no-store',
		...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
		...headers
	});
	response.end(payload);
}

class BodyTooLarge extends Error {}

/** Read the request body up to the limit. */
function readBody(request: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		request.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				reject(new BodyTooLarge());
				request.removeAllListeners('data');
				request.resume();
				return;
			}
			chunks.push(chunk);
		});
		request.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		request.once('error', reject);
	});
}

/** Create the listener. The caller decides the port and address. */
export function createBrainServer(
	settings: BrainSettings,
	handle: ((message: unknown) => Promise<JsonRpcResponse | null>) | undefined = undefined,
	registerGateway = true,
	localOnly = false
): Server {
	const handleMessage =
		handle ??
		((message: unknown) =>
			handleMcpMessage(message, undefined, [], localOnly ? 'local' : 'remote'));
	const gateway = { publicUrl: settings.publicUrl, localOnly };
	if (registerGateway) brainState.gateway = gateway;
	let active = 0;
	const files = new ScreenshotFiles();
	const recordings = new DisplayRecordings();
	const uploads = new UploadTickets();
	const publicFiles =
		settings.publicScreenshotLinks && !localOnly ? new ScreenshotFiles(false, true) : undefined;
	// Expired grants also end while nobody calls the endpoint or opens the dashboard.
	const sweep = setInterval(() => {
		pruneExpiredGrants();
		files.sweep();
		uploads.sweep();
		recordings.sweep();
		publicFiles?.sweep();
		screenshotViews.sweep();
	}, 5000);
	sweep.unref();

	async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const requestUrl = new URL(request.url ?? '/', 'http://localhost');
		const path = requestUrl.pathname;
		const publicFile =
			publicFiles && !requestUrl.search ? PUBLIC_SCREENSHOT_ROUTE.exec(path) : null;
		const uploadOrigin = localOnly ? undefined : screenshotPublicOrigin(gateway.publicUrl);
		const upload = uploadOrigin && !requestUrl.search ? UPLOAD_ROUTE.exec(path) : null;
		const file = SCREENSHOT_FILE_ROUTE.exec(path);
		const recordingOrigin =
			settings.publicRecordingLinks && !localOnly
				? screenshotPublicOrigin(gateway.publicUrl)
				: undefined;
		const publicRecording =
			recordingOrigin && !requestUrl.search ? PUBLIC_RECORDING_ROUTE.exec(path) : null;
		const recording = RECORDING_FILE_ROUTE.exec(path);
		if (path !== MCP_PATH && !file && !publicFile && !recording && !publicRecording && !upload)
			return send(response, 404, { error: 'Not found' });
		if (
			!publicFile &&
			!publicRecording &&
			!upload &&
			!bearerMatches(request.headers.authorization, settings.token)
		)
			return send(
				response,
				401,
				{ error: 'Authentication required' },
				{ 'WWW-Authenticate': 'Bearer realm="devcontainer-dashboard"' }
			);
		// Brain calls server to server. A browser origin indicates a cross-site request.
		if (request.headers.origin)
			return send(response, 403, { error: 'Browser requests are not accepted' });
		if (upload) {
			if (request.method !== 'PUT')
				return send(response, 405, { error: 'Use PUT' }, { Allow: 'PUT', Connection: 'close' });
			if (request.headers['content-type'] !== 'application/octet-stream')
				return send(response, 415, { error: 'Expected a binary file' }, { Connection: 'close' });
			if (active >= MAX_CONCURRENT_REQUESTS)
				return send(
					response,
					503,
					{ error: 'Too many concurrent requests' },
					{ Connection: 'close' }
				);
			const cancel = new AbortController();
			response.once('close', () => cancel.abort());
			active++;
			try {
				const result = await uploads.redeem(upload[1], request, cancel.signal);
				if (!response.destroyed) send(response, 201, result, { 'Cache-Control': 'no-store' });
			} catch (cause) {
				if (!response.destroyed) {
					const known = cause instanceof UploadError || cause instanceof BrainAccessError;
					send(
						response,
						known ? cause.status : 409,
						{ error: known ? cause.message : 'Could not store the upload.' },
						{ 'Cache-Control': 'no-store', Connection: 'close' }
					);
				}
			} finally {
				active--;
			}
			return;
		}
		if (recording || publicRecording) {
			if (request.method !== 'GET')
				return send(response, 405, { error: 'Use GET' }, { Allow: 'GET' });
			if (active >= MAX_CONCURRENT_REQUESTS)
				return send(response, 503, { error: 'Too many concurrent requests' });
			active++;
			try {
				const video = publicRecording
					? await recordings.redeemPublic(publicRecording[1])
					: await recordings.download(recording![1]);
				if (!video || video.signal.aborted)
					return send(response, 404, { error: 'Recording unavailable' });
				if (response.destroyed) return;
				response.writeHead(200, {
					'Cache-Control': 'no-store',
					'Content-Type': 'video/mp4',
					'Content-Length': video.size,
					'Content-Disposition': 'attachment; filename="display.mp4"',
					'X-Robots-Tag': 'noindex, nofollow',
					'X-Content-Type-Options': 'nosniff',
					'Referrer-Policy': 'no-referrer'
				});
				const signal = AbortSignal.any([video.signal, AbortSignal.timeout(60_000)]);
				await pipeline(createReadStream(video.path), response, { signal }).catch(() =>
					response.destroy()
				);
			} finally {
				active--;
			}
			return;
		}
		if (file || publicFile) {
			if (request.method !== 'GET')
				return send(response, 405, { error: 'Use GET' }, { Allow: 'GET' });
			if (active >= MAX_CONCURRENT_REQUESTS)
				return send(response, 503, { error: 'Too many concurrent requests' });
			active++;
			try {
				const image = publicFile
					? await publicFiles?.redeem(publicFile[1])
					: await files.redeem(file![1]);
				if (!image) return send(response, 404, { error: 'Screenshot unavailable' });
				response.writeHead(200, {
					'Cache-Control': 'no-store',
					'Content-Type': 'image/jpeg',
					'Content-Length': image.length,
					'Content-Disposition': 'attachment; filename="container-screenshot.jpg"',
					'X-Content-Type-Options': 'nosniff',
					'Referrer-Policy': 'no-referrer',
					'X-Robots-Tag': 'noindex, nofollow'
				});
				const deadline = setTimeout(() => response.destroy(), 15_000);
				try {
					await new Promise<void>((resolve) => {
						if (response.destroyed) return resolve();
						response.once('close', resolve);
						response.end(image, resolve);
					});
				} finally {
					clearTimeout(deadline);
				}
			} finally {
				active--;
			}
			return;
		}
		if (request.method !== 'POST')
			return send(response, 405, { error: 'Use POST' }, { Allow: 'POST' });
		if (!/^application\/json\s*(;|$)/i.test(request.headers['content-type'] ?? ''))
			return send(response, 415, { error: 'Content-Type must be application/json' });
		if (active >= MAX_CONCURRENT_REQUESTS)
			return send(response, 503, { error: 'Too many concurrent requests' }, { 'Retry-After': '5' });
		active++;
		try {
			let body: string;
			try {
				body = await readBody(request);
			} catch (cause) {
				if (cause instanceof BodyTooLarge)
					return send(response, 413, { error: 'Request body too large' }, { Connection: 'close' });
				throw cause;
			}
			let message: unknown;
			try {
				message = JSON.parse(body);
			} catch {
				return send(response, 400, {
					jsonrpc: '2.0',
					id: null,
					error: { code: -32700, message: 'Parse error' }
				});
			}
			const origin = publicFiles && screenshotPublicOrigin(gateway.publicUrl);
			const dispatch = () =>
				recordingScope.run(recordings, () =>
					screenshotFileScope.run(files, () =>
						publicFiles && origin
							? publicScreenshotScope.run({ files: publicFiles, origin }, () =>
									handleMessage(message)
								)
							: handleMessage(message)
					)
				);
			const dispatchUpload = () =>
				uploadOrigin
					? uploadScope.run({ tickets: uploads, origin: uploadOrigin }, dispatch)
					: dispatch();
			const reply = await (recordingOrigin
				? publicRecordingOrigin.run(recordingOrigin, dispatchUpload)
				: dispatchUpload());
			if (!reply) return send(response, 202);
			send(response, 200, reply);
		} finally {
			active--;
		}
	}

	const server = createServer((request, response) => {
		serve(request, response).catch((cause) => {
			console.error('[brain] request failed', cause);
			if (!response.headersSent) send(response, 500, { error: 'Internal error' });
			else response.destroy();
		});
	});
	server.on('close', () => {
		clearInterval(sweep);
		files.clear();
		uploads.clear();
		recordings.clear();
		publicFiles?.clear();
		if (registerGateway && brainState.gateway === gateway) brainState.gateway = undefined;
	});
	return server;
}

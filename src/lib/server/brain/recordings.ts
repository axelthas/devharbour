/** Listener-owned background recordings of one granted VNC display. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ContainerInspectInfo } from 'dockerode';
import type { Crop } from '../displayInput.js';
import { openRecordingFrames, ScreenshotError, type Frame } from '../vncScreenshot.js';
import { browserActionLog } from './browser.js';
import { brainState, type BrainGrant } from './state.js';

export const RECORDING_FILE_ROUTE = /^\/mcp\/recording-files\/(r_[a-f0-9]{48})$/;
export const RECORDING_LIMITS = { seconds: 300, defaultSeconds: 60, fps: 10, defaultFps: 5 };
export const PUBLIC_RECORDING_ROUTE = /^\/mcp\/recording-download\/([a-f0-9]{48})$/;
export const publicRecordingOrigin = new AsyncLocalStorage<string>();
const PUBLIC_TTL_MS = 60_000;
const FILE_BYTES = 64 * 1024 * 1024;
const RETENTION_MS = 120_000;
const ENCODER_MS = 10_000;
const MAX_ACTIVE = 2;
const MAX_JOBS = 4;
const STOP = Symbol('Finish recording');
export const recordingScope = new AsyncLocalStorage<DisplayRecordings>();

type Options = { seconds: number; fps: number; crop?: Crop };
type FrameSource = { read: () => Promise<Frame>; close: () => unknown };
/** Opens the frames of one recording; VNC by default, a browser page for browser grants. */
export type FrameOpener = (crop: Crop | undefined, signal: AbortSignal) => Promise<FrameSource>;
type Job = {
	/** When frame capture ended; bounds the action log of a browser recording */
	ended?: number;
	id: string;
	grant: BrainGrant;
	authorize: () => Promise<void>;
	started: number;
	until: number;
	stop: AbortController;
	cancel: AbortController;
	status: 'starting' | 'recording' | 'finalizing' | 'ready' | 'failed';
	frames: number;
	directory?: string;
	path?: string;
	size?: number;
	expires?: number;
	publicLink?: { token: string; expires: number };
	error?: string;
};

// The operator dashboard and MCP listener may load different bundles in the same process.
const shared = globalThis as typeof globalThis & {
	__devharbourRecordingRevoke?: Set<(id: string) => void>;
};
const revokers = (shared.__devharbourRecordingRevoke ??= new Set());

/** Cancel recordings across all listeners as soon as the operator revokes access. */
export function revokeDisplayRecordings(id: string): void {
	for (const revoke of revokers) revoke(id);
}

/** Check permission without Docker; the job also polls and revalidates Docker asynchronously. */
function current(grant: BrainGrant): boolean {
	return (
		brainState.grants.get(grant.id) === grant &&
		grant.allowScreenshot === true &&
		grant.expiresAt > Date.now()
	);
}

/** Start a fixed-argument encoder that writes only to this job's private directory. */
function startEncoder(frame: Frame, fps: number, path: string, signal: AbortSignal) {
	const child = spawn(
		'ffmpeg',
		[
			'-hide_banner',
			'-loglevel',
			'error',
			'-nostdin',
			'-n',
			'-f',
			'rawvideo',
			'-pixel_format',
			'rgb0',
			'-video_size',
			`${frame.width}x${frame.height}`,
			'-framerate',
			String(fps),
			'-i',
			'pipe:0',
			'-an',
			'-vf',
			'scale=w=min(1920\\,iw):h=min(1080\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2,pad=ceil(iw/2)*2:ceil(ih/2)*2',
			'-pix_fmt',
			'yuv420p',
			'-c:v',
			'libx264',
			'-preset',
			'ultrafast',
			'-threads',
			'2',
			'-movflags',
			'+faststart',
			'-fs',
			String(FILE_BYTES),
			'-f',
			'mp4',
			path
		],
		{ stdio: ['pipe', 'ignore', 'ignore'], signal, killSignal: 'SIGKILL' }
	);
	let exited = false;
	const done = new Promise<boolean>((resolve) => {
		child.on('error', () => {});
		child.once('close', (code) => {
			exited = true;
			resolve(code === 0);
		});
	});
	child.stdin.on('error', () => {});
	return {
		/** Wait for one write before accepting another frame. */
		write: (pixels: Buffer) =>
			new Promise<void>((resolve, reject) => {
				if (exited || signal.aborted) return reject(new Error('Recording encoder stopped'));
				child.stdin.write(pixels, (error) => (error ? reject(error) : resolve()));
			}),
		finish: () => child.stdin.end(),
		kill: () => {
			if (!exited) child.kill('SIGKILL');
		},
		done
	};
}

/** Recheck the live run without overlapping or waiting for a stalled Docker request. */
function watchGrant(job: Job) {
	let checking = false;
	const timer = setInterval(async () => {
		if (!current(job.grant)) return job.cancel.abort();
		if (checking) return;
		checking = true;
		try {
			await job.authorize();
		} catch {
			job.cancel.abort();
		} finally {
			checking = false;
		}
	}, 1000);
	timer.unref();
	return timer;
}

/** Capture on a monotonic clock. Repeat the preceding frame if a read misses a frame slot. */
async function writeFrames(
	job: Job,
	options: Options,
	frames: FrameSource,
	first: Frame,
	encoder: ReturnType<typeof startEncoder>
) {
	const started = performance.now();
	const step = 1000 / options.fps;
	let frame = first;
	const captureSignal = AbortSignal.any([job.stop.signal, job.cancel.signal]);
	for (;;) {
		job.cancel.signal.throwIfAborted();
		if (!current(job.grant)) throw new Error('Display grant ended');
		await encoder.write(frame.pixels);
		job.frames++;
		try {
			await sleep(Math.max(0, started + job.frames * step - performance.now()), undefined, {
				signal: captureSignal
			});
			const next = await frames.read();
			const slot = Math.min(
				options.seconds * options.fps - 1,
				Math.floor((performance.now() - started) / step)
			);
			while (job.frames < slot && !captureSignal.aborted) {
				await encoder.write(frame.pixels);
				job.frames++;
			}
			frame = next;
		} catch (error) {
			if (job.stop.signal.reason === STOP && !job.cancel.signal.aborted) return;
			throw error;
		}
		if (job.stop.signal.aborted) return;
		if (job.frames >= options.seconds * options.fps) return;
	}
}

export class DisplayRecordings {
	private readonly jobs = new Map<string, Job>();
	private readonly revoke = (id: string) => {
		for (const job of this.jobs.values()) if (job.grant.id === id) this.discard(job);
	};

	private readonly connect: typeof openRecordingFrames;
	private readonly encode: typeof startEncoder;

	constructor(connect = openRecordingFrames, encode = startEncoder) {
		this.connect = connect;
		this.encode = encode;
		revokers.add(this.revoke);
	}

	/** Reserve one slot and return before connecting to VNC or opening the encoder. */
	start(
		grant: BrainGrant,
		info: ContainerInspectInfo | undefined,
		options: Options,
		authorize: () => Promise<void>,
		open?: FrameOpener
	) {
		this.sweep();
		if (!current(grant)) throw new ScreenshotError('Display recording access ended.', 409);
		const jobs = [...this.jobs.values()];
		const running = jobs.filter(({ status }) =>
			['starting', 'recording', 'finalizing'].includes(status)
		);
		if (
			jobs.length >= MAX_JOBS ||
			running.length >= MAX_ACTIVE ||
			running.some((job) => job.grant.containerId === grant.containerId)
		)
			throw new ScreenshotError(
				'Display recording is busy. Stop a recording or wait for its file to expire.',
				429
			);
		const started = Date.now();
		const job: Job = {
			id: `r_${randomBytes(24).toString('hex')}`,
			grant,
			authorize,
			started,
			until: started + options.seconds * 1000,
			stop: new AbortController(),
			cancel: new AbortController(),
			status: 'starting',
			frames: 0
		};
		this.jobs.set(job.id, job);
		const frames: FrameOpener =
			open ??
			((crop, signal) => {
				if (!info) throw new ScreenshotError('Display recording needs a container.', 409);
				return this.connect(info, crop, signal);
			});
		void this.run(job, frames, options);
		return this.view(job);
	}

	/** Record, finalize on normal stop, and never publish an incomplete or revoked file. */
	private async run(job: Job, open: FrameOpener, options: Options): Promise<void> {
		const limit = setTimeout(() => job.stop.abort(STOP), Math.max(0, job.until - Date.now()));
		limit.unref();
		const poll = watchGrant(job);
		// Also bound a stalled pipe or encoder even if a normal stop cannot complete.
		const hardLimit = setTimeout(
			() => job.cancel.abort(),
			Math.max(0, job.until - Date.now()) + ENCODER_MS
		);
		hardLimit.unref();
		const signal = AbortSignal.any([job.stop.signal, job.cancel.signal]);
		let frames: FrameSource | undefined;
		let encoder: ReturnType<typeof startEncoder> | undefined;
		try {
			job.directory = await mkdtemp(join(tmpdir(), 'devharbour-recording-'));
			signal.throwIfAborted();
			frames = await open(options.crop, signal);
			await job.authorize();
			const first = await frames.read();
			signal.throwIfAborted();
			const path = join(job.directory, 'display.mp4');
			encoder = this.encode(first, options.fps, path, job.cancel.signal);
			job.status = 'recording';
			// Stop the job if FFmpeg exits unexpectedly, including hitting its file limit.
			void encoder.done.then(() => {
				if (job.status === 'recording') job.cancel.abort();
			});
			await writeFrames(job, options, frames, first, encoder);
			frames.close();
			job.ended = Date.now();
			job.status = 'finalizing';
			encoder.finish();
			const finalize = setTimeout(() => job.cancel.abort(), ENCODER_MS);
			finalize.unref();
			try {
				if (!(await encoder.done)) throw new Error('Encoder failed');
				job.cancel.signal.throwIfAborted();
				const size = (await stat(path)).size;
				if (!job.frames || size <= 0 || size >= FILE_BYTES || !current(job.grant))
					throw new Error('Recording unavailable');
				job.path = path;
				job.size = size;
				job.expires = Math.min(job.grant.expiresAt, Date.now() + RETENTION_MS);
				job.status = 'ready';
			} finally {
				clearTimeout(finalize);
			}
		} catch {
			encoder?.kill();
			await encoder?.done;
			job.status = 'failed';
			job.error = job.frames
				? 'Recording did not complete or exceeded its limits.'
				: 'No video frames were recorded. Check the display and encoder, or allow more time before stopping.';
			job.expires = Date.now() + RETENTION_MS;
		} finally {
			frames?.close();
			clearTimeout(limit);
			clearTimeout(hardLimit);
			clearInterval(poll);
			if (job.status !== 'ready' || !this.jobs.has(job.id)) await this.removeFile(job);
		}
	}

	/** Revalidate ownership and optionally start finalization. Repeated stops are harmless. */
	async status(id: string, stop = false) {
		const job = await this.authorizedJob(id);
		if (!job) throw new ScreenshotError('Recording unavailable or expired.', 409);
		if (stop && ['starting', 'recording'].includes(job.status) && !job.stop.signal.aborted) {
			job.stop.abort(STOP);
			// A hung write must not keep a stopped job alive until its full duration limit.
			const timeout = setTimeout(() => {
				if (['starting', 'recording', 'finalizing'].includes(job.status)) job.cancel.abort();
			}, ENCODER_MS);
			timeout.unref();
		}
		return this.view(job);
	}

	/** Create one live, one-time download reference for this completed recording. */
	publicFile(id: string) {
		this.sweep();
		const job = this.jobs.get(id);
		if (job?.status !== 'ready' || !job.expires || !job.size)
			throw new ScreenshotError('Recording unavailable or expired.', 409);
		const now = Date.now();
		if (!job.publicLink || job.publicLink.expires <= now)
			job.publicLink = {
				token: randomBytes(24).toString('hex'),
				expires: Math.min(job.expires, now + PUBLIC_TTL_MS)
			};
		return {
			path: `/mcp/recording-download/${job.publicLink.token}`,
			filename: 'display.mp4',
			mimeType: 'video/mp4',
			sizeBytes: job.size,
			expiresAt: new Date(job.publicLink.expires).toISOString()
		};
	}

	/** Check the container run and consume the exact token before returning the file. */
	async redeemPublic(token: string) {
		this.sweep();
		const job = [...this.jobs.values()].find((entry) => entry.publicLink?.token === token);
		const link = job?.publicLink;
		if (!job || !link || link.expires <= Date.now()) return undefined;
		const video = await this.download(job.id);
		if (!video || video.signal.aborted || job.publicLink !== link || link.expires <= Date.now())
			return undefined;
		job.publicLink = undefined;
		return video;
	}

	/** Resolve a completed file only on the same listener and after a fresh live-run check. */
	async download(id: string) {
		const job = await this.authorizedJob(id);
		if (job?.status !== 'ready' || !job.path || !job.size) return undefined;
		return { path: job.path, size: job.size, signal: job.cancel.signal };
	}

	/** Abort or remove jobs whose grant or retention window ended. */
	sweep(): void {
		for (const job of this.jobs.values())
			if (!current(job.grant) || (job.expires !== undefined && job.expires <= Date.now()))
				this.discard(job);
	}

	/** End all recording and download activity when the owning listener closes. */
	clear(): void {
		revokers.delete(this.revoke);
		for (const job of this.jobs.values()) this.discard(job);
	}

	/** Do not expose job data after revocation, even if Docker checks finish out of order. */
	private async authorizedJob(id: string) {
		this.sweep();
		const job = this.jobs.get(id);
		if (!job) return undefined;
		try {
			await job.authorize();
		} catch {
			this.discard(job);
			return undefined;
		}
		this.sweep();
		return this.jobs.get(id) === job ? job : undefined;
	}

	/** Revoke the file immediately; active jobs remove it after the encoder exits. */
	private discard(job: Job): void {
		this.jobs.delete(job.id);
		job.cancel.abort();
		if (job.status === 'ready' || job.status === 'failed') void this.removeFile(job);
	}

	/** Remove only a directory allocated by this job. */
	private async removeFile(job: Job): Promise<void> {
		if (job.directory) await rm(job.directory, { recursive: true, force: true }).catch(() => {});
	}

	/** Publish metadata, not bytes or the path on disk. */
	private view(job: Job) {
		return {
			recording_id: job.id,
			status:
				job.stop.signal.aborted && ['starting', 'recording'].includes(job.status)
					? 'finalizing'
					: job.status,
			frames: job.frames,
			started_at: new Date(job.started).toISOString(),
			stop_at: new Date(job.until).toISOString(),
			// A browser recording lists what Brain did, timed from the first frame, for narration.
			...(job.grant.kind === 'browser' && {
				actions: browserActionLog(
					job.grant.id,
					job.started,
					job.ended ?? Math.min(Date.now(), job.until)
				)
			}),
			...(job.error && { error: job.error }),
			...(job.status === 'ready' &&
				job.expires !== undefined && {
					file: {
						path: `/mcp/recording-files/${job.id}`,
						filename: 'display.mp4',
						mimeType: 'video/mp4',
						sizeBytes: job.size,
						expiresAt: new Date(job.expires).toISOString()
					}
				})
		};
	}
}

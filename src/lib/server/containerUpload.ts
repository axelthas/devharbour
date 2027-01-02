/** Stream one file to a private inbox using the container's selected execution user. */
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Transform } from 'node:stream';
import type { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import docker from './docker.js';
import { execCapture } from './editor/exec.js';

export const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
export const MAX_UPLOADS = 4;
export const UPLOAD_TIMEOUT = 5 * 60_000;
let active = 0;

export class UploadError extends Error {
	readonly status: number;
	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

/** Names are basenames only. Leave room for a collision suffix. */
export function uploadName(value: unknown): string {
	if (
		typeof value !== 'string' ||
		!value.trim() ||
		value === '.' ||
		value === '..' ||
		/[\\/\p{Cc}\p{Cf}]/u.test(value) ||
		Buffer.byteLength(value) > 200
	)
		throw new UploadError(
			'Choose a valid filename without path separators or control characters.',
			400
		);
	return value;
}

/** Refuse unknown or unbounded sizes before accepting any bytes. */
export function uploadSize(value: unknown): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
		throw new UploadError('A valid file size is required.', 400);
	if (value > MAX_UPLOAD_BYTES) throw new UploadError('Files must be 256 MiB or smaller.', 413);
	return value;
}

interface Target {
	containerId: string;
	startedAt: string;
	execUser?: string;
}

// Use relative names only after entering and checking each private directory. No input is shell code.
const inbox = `set -eu
umask 077
case "\${HOME:-}" in /*) ;; *) exit 1;; esac
cd -P -- "$HOME"
for dir in .devharbour inbox "$1"; do
  [ ! -L "$dir" ] || exit 1
  mkdir -m 700 -- "$dir" 2>/dev/null || [ -d "$dir" ]
  cd -P -- "$dir"
  [ "$(stat -c %u .)" = "$(id -u)" ] && [ "$(stat -c %a .)" = 700 ] || exit 1
done
`;
const stage =
	inbox +
	`set -C
cat > "./$2"
[ "$(wc -c < "./$2")" -eq "$3" ]`;
const publish =
	inbox +
	`name=$3
stem=\${name%.*}
ext=\${name#"$stem"}
if [ -z "$stem" ]; then stem=$name; ext=; fi
n=1
while [ "$n" -le 1000 ]; do
  if ln -T -- "./$2" "./$name" 2>/dev/null; then
    printf '%s/%s' "$PWD" "$name"
    exit 0
  fi
  [ -e "./$name" ] || [ -L "./$name" ] || exit 1
  n=$((n+1))
  name=$stem-$n$ext
done
exit 1`;

/** Deliver staged bytes over binary Docker stdin and require an explicit successful exit. */
async function stageInContainer(
	target: Target,
	bytes: string,
	args: string[],
	signal: AbortSignal
) {
	const job = await docker.getContainer(target.containerId).exec({
		Cmd: ['sh', '-c', stage, 'devharbour-upload', ...args],
		...(target.execUser ? { User: target.execUser } : {}),
		AttachStdin: true,
		AttachStdout: true,
		AttachStderr: true,
		Tty: false
	});
	const channel = await job.start({ hijack: true, stdin: true });
	const output = new PassThrough();
	output.resume();
	docker.modem.demuxStream(channel, output, output);
	try {
		const received = finished(channel, { writable: false, signal, cleanup: true });
		// Docker exec waits for a write-side EOF before it can exit and close stdout.
		const sent = pipeline(createReadStream(bytes), channel, { signal, end: false }).then(() => {
			channel.end();
		});
		await Promise.all([received, sent]);
		if ((await job.inspect()).ExitCode !== 0)
			throw new UploadError('The container could not stage the file.', 409);
	} finally {
		channel.destroy();
		output.destroy();
	}
}

/** Check the exact running container before staging and before making a file visible. */
async function checkRun(target: Target) {
	const info = await docker
		.getContainer(target.containerId)
		.inspect()
		.catch(() => undefined);
	if (
		!info?.State.Running ||
		info.Id !== target.containerId ||
		info.State.StartedAt !== target.startedAt
	)
		throw new UploadError('The target container stopped or restarted.', 409);
}

/** Stage complete bytes, validate authority again, and publish without replacing an existing path. */
export async function storeContainerUpload(
	target: Target,
	source: Readable,
	name: string,
	size: number,
	recheck: () => Promise<unknown>,
	cancellation?: AbortSignal
) {
	uploadName(name);
	uploadSize(size);
	if (active >= MAX_UPLOADS) throw new UploadError('Too many uploads. Try again shortly.', 503);
	active++;
	let scratch: string | undefined;
	let cleanup: (() => Promise<unknown>) | undefined;
	try {
		const timeout = AbortSignal.timeout(UPLOAD_TIMEOUT);
		const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
		const check = async () => {
			signal.throwIfAborted();
			await checkRun(target);
			await recheck();
			signal.throwIfAborted();
		};
		await check();
		scratch = await mkdtemp(join(tmpdir(), 'devharbour-upload-'));
		const bytes = join(scratch, 'bytes');
		let received = 0;
		const count = new Transform({
			transform(chunk: Buffer, _encoding, callback) {
				received += chunk.length;
				if (received > size)
					callback(new UploadError('The body exceeds the declared file size.', 413));
				else callback(null, chunk);
			}
		});
		await pipeline(source, count, createWriteStream(bytes, { flags: 'wx', mode: 0o600 }), {
			signal
		});
		if (received !== size) throw new UploadError('The file was not received in full.', 400);
		await check();
		const date = new Date().toISOString().slice(0, 10);
		const temp = `.partial-${randomUUID()}`;
		const run = (script: string, ...args: string[]) =>
			execCapture(
				target.containerId,
				['sh', '-c', script, 'devharbour-upload', date, temp, ...args],
				{ user: target.execUser }
			);
		cleanup = () => run(inbox + 'rm -f -- "./$2"');
		await stageInContainer(target, bytes, [date, temp, String(size)], signal);
		await check();
		const result = await run(publish, name);
		if (result.code !== 0 || !result.stdout.startsWith('/'))
			throw new UploadError('The container could not publish the file to its inbox.', 409);
		return { path: result.stdout, name: result.stdout.split('/').at(-1), size };
	} finally {
		await cleanup?.().catch(() => {});
		if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {});
		active--;
	}
}

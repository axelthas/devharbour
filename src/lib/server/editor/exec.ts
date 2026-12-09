/**
 * Docker exec helpers for the editor. Every command is a fixed argument vector that the
 * server builds; no shell text comes from a browser.
 */
import { PassThrough, type Duplex } from 'node:stream';
import docker from '../docker.js';

export interface ExecOptions {
	/** User name, UID or `uid:gid`. Undefined: the container's default user. */
	user?: string;
	env?: string[];
	timeoutMs?: number;
}

export interface ExecResult {
	/** Exit code, or null when the command did not finish within the timeout. */
	code: number | null;
	stdout: string;
	stderr: string;
}

const OUTPUT_LIMIT = 256 * 1024;

/** Run one command, collect bounded output and return its exit code. */
export async function execCapture(
	containerId: string,
	command: string[],
	options: ExecOptions = {}
): Promise<ExecResult> {
	const exec = await docker.getContainer(containerId).exec({
		Cmd: command,
		...(options.user ? { User: options.user } : {}),
		...(options.env ? { Env: options.env } : {}),
		AttachStdout: true,
		AttachStderr: true
	});
	const stream = await exec.start({ hijack: true, stdin: false });
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	docker.modem.demuxStream(stream, stdout, stderr);
	const collected = { stdout: '', stderr: '' };
	for (const [name, source] of [
		['stdout', stdout],
		['stderr', stderr]
	] as const) {
		source.on('data', (chunk: Buffer) => {
			if (collected[name].length < OUTPUT_LIMIT) collected[name] += chunk.toString('utf8');
		});
	}
	const finished = await new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => {
			stream.destroy();
			resolve(false);
		}, options.timeoutMs ?? 15_000);
		const done = (value: boolean) => {
			clearTimeout(timer);
			resolve(value);
		};
		stream.once('end', () => done(true));
		stream.once('close', () => done(true));
		stream.once('error', () => done(false));
	});
	if (!finished) return { code: null, ...collected };
	const code = (await exec.inspect()).ExitCode;
	return { code: typeof code === 'number' ? code : null, ...collected };
}

/** Start a command that keeps running in the container after this call returns. */
export async function execDetached(
	containerId: string,
	command: string[],
	options: ExecOptions = {}
): Promise<void> {
	const exec = await docker.getContainer(containerId).exec({
		Cmd: command,
		...(options.user ? { User: options.user } : {}),
		...(options.env ? { Env: options.env } : {}),
		AttachStdout: false,
		AttachStderr: false
	});
	await exec.start({ Detach: true });
}

export interface ExecPipe {
	/** Raw Docker connection. Write to it to feed stdin; destroy it to stop the command. */
	connection: Duplex;
	/** Demultiplexed standard output of the command. */
	output: PassThrough;
}

/** Run a command with stdin attached, for a byte stream in both directions. */
export async function execPipe(
	containerId: string,
	command: string[],
	options: ExecOptions = {}
): Promise<ExecPipe> {
	const exec = await docker.getContainer(containerId).exec({
		Cmd: command,
		...(options.user ? { User: options.user } : {}),
		...(options.env ? { Env: options.env } : {}),
		AttachStdin: true,
		AttachStdout: true,
		AttachStderr: true,
		Tty: false
	});
	const connection = await exec.start({ hijack: true, stdin: true });
	const output = new PassThrough();
	const errors = new PassThrough();
	errors.resume();
	docker.modem.demuxStream(connection, output, errors);
	connection.once('end', () => output.end());
	connection.once('close', () => output.end());
	connection.once('error', () => output.destroy());
	return { connection, output };
}

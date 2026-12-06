/**
 * Editor sessions. One session is one code-server process in one container. DevHarbour
 * starts it on demand from the pinned runtime and reaches it only through `docker exec`:
 * code-server listens on a Unix socket in a private directory of its user, and no port is
 * published. A loopback listener in this process bridges the Tailscale service gateway
 * to that socket. The gateway authenticates the dashboard session; the bridge accepts a
 * connection only when its first request carries the key of the session.
 *
 * The process keeps running when DevHarbour stops. code-server stops itself after the
 * idle time, and a later start finds and reuses a live socket.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import docker from '../docker.js';
import type { EditorKind, EditorSession, EditorStepState } from '../../editorTypes.js';
import { execCapture, execDetached, execPipe, type ExecOptions } from './exec.js';
import {
	EDITOR_ROOT,
	editorArch,
	emptyEntriesTar,
	runtimeArchive,
	runtimeMarker,
	runtimePath,
	type EditorArch
} from './runtime.js';

/** Pseudo container port of an editor session in the Tailscale service journal. */
export const EDITOR_SERVICE_PORT = '13337';
/** Header that the service gateway adds on the loopback hop to the bridge. */
export const EDITOR_KEY_HEADER = 'x-devharbour-editor-key';
const MAX_SESSIONS = 8;
const MAX_EXTENSIONS = 40;
const HEAD_LIMIT = 65_536;

/** What a caller resolved from live Docker state before it asks for an editor. */
export interface EditorSpec {
	kind: EditorKind;
	/** Full 64-character Docker ID. */
	containerId: string;
	containerName: string;
	title: string;
	/** Exec user. Undefined: the container's default user. */
	user?: string;
	env?: string[];
	folder: string;
	/** Extension identifiers from devcontainer.json. */
	extensions: string[];
}

interface Internal {
	view: EditorSession;
	spec: EditorSpec;
	key: string;
	port: number;
	server?: Server;
	sockets: Set<Socket>;
	socketPath: string;
	node: string;
	monitor?: ReturnType<typeof setInterval>;
	removed: boolean;
}

/** A failure with a message that is safe to show to the operator. */
class StartError extends Error {}

const shared = globalThis as typeof globalThis & {
	__devharbourEditors?: { sessions: Map<string, Internal>; fills: Map<string, Promise<void>> };
};
const state = (shared.__devharbourEditors ??= { sessions: new Map(), fills: new Map() });

/** Minutes without a connection after which code-server stops itself. */
export function editorIdleMinutes(): number {
	const value = Number(process.env.EDITOR_IDLE_MINUTES ?? '30');
	return Number.isInteger(value) && value >= 5 && value <= 720 ? value : 30;
}

const STEPS = [
	'Check the container',
	'Provide the editor runtime',
	'Start code-server',
	'Connect DevHarbour to the editor'
];

/** Print the CPU, the user and the C library. Each value is on its own line. */
const PROBE =
	'uname -m; id -u; id -un 2>/dev/null || id -u; ' +
	'if ls /lib/ld-musl-* >/dev/null 2>&1; then echo musl; else echo glibc; fi';

/**
 * Start code-server on a Unix socket in a directory that only its user can enter.
 * `$0` is the code-server launcher and `$1` the idle time in seconds. The shell
 * replaces itself, so the recorded process ID is the process ID of code-server.
 */
const START = [
	'd="/tmp/.devharbour-editor-$(id -u)"',
	'mkdir -p "$d" && chmod 700 "$d" || exit 70',
	'[ "$(stat -c %u "$d" 2>/dev/null)" = "$(id -u)" ] || exit 70',
	'rm -f "$d/code-server.sock"',
	'echo $$ > "$d/pid"',
	'exec "$0" --socket "$d/code-server.sock" --socket-mode 600 --auth none --disable-telemetry ' +
		'--disable-update-check --idle-timeout-seconds "$1" >"$d/code-server.log" 2>&1'
].join('; ');

/** Stop the recorded process: TERM first, KILL after three seconds. */
const STOP = [
	'd="/tmp/.devharbour-editor-$(id -u)"',
	'p=$(cat "$d/pid" 2>/dev/null) || exit 0',
	'kill "$p" 2>/dev/null || exit 0',
	'i=0; while kill -0 "$p" 2>/dev/null && [ "$i" -lt 30 ]; do sleep 0.1; i=$((i+1)); done',
	'kill -9 "$p" 2>/dev/null',
	'rm -f "$d/pid" "$d/code-server.sock"',
	'exit 0'
].join('; ');

/** Bundled-node program: copy stdin to the socket and the socket to stdout. */
const RELAY =
	"const s=require('net').connect(process.argv[1]);" +
	'process.stdin.pipe(s);s.pipe(process.stdout);' +
	"s.on('error',()=>{process.exitCode=1;process.stdin.destroy()});" +
	"s.on('close',()=>process.stdin.destroy());";

/** Bundled-node program: exit 0 when something accepts connections on the socket. */
const ALIVE =
	"const s=require('net').connect(process.argv[1]);" +
	"s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1));";

/** Options of every command that runs as the editor user. */
function asUser(spec: EditorSpec, timeoutMs?: number): ExecOptions {
	return { user: spec.user, env: spec.env, timeoutMs };
}

/** Mark the steps before `index` as done and `index` as active. */
function step(session: Internal, index: number, text?: string) {
	session.view.steps = session.view.steps.map((item, position) => ({
		text: position === index && text ? text : item.text,
		state: (position < index
			? 'done'
			: position === index
				? 'active'
				: 'pending') as EditorStepState
	}));
}

/** Run one fill of a container or a volume at a time. */
function once(key: string, work: () => Promise<void>): Promise<void> {
	const running = state.fills.get(key);
	if (running) return running;
	const result = work().finally(() => state.fills.delete(key));
	state.fills.set(key, result);
	return result;
}

/** The part of a Docker container that accepts a tar archive. */
interface ArchiveTarget {
	putArchive(file: NodeJS.ReadableStream | Buffer, options: { path: string }): Promise<unknown>;
}

/** Extract the release archive and then the completion marker into `target`. */
async function extractRuntime(target: ArchiveTarget, archive: string, arch: EditorArch) {
	await target.putArchive(createReadStream(archive), { path: EDITOR_ROOT });
	await target.putArchive(emptyEntriesTar([{ name: runtimeMarker(arch), mode: 0o644 }]), {
		path: EDITOR_ROOT
	});
}

/** Copy the runtime into the file system of one container. No command runs in it. */
async function fillContainer(containerId: string, archive: string, arch: EditorArch) {
	const container = docker.getContainer(containerId);
	await container.putArchive(
		emptyEntriesTar([
			{ name: 'opt/', mode: 0o755 },
			{ name: 'opt/devharbour/', mode: 0o755 },
			{ name: 'opt/devharbour/editor/', mode: 0o755 }
		]),
		{ path: '/' }
	);
	await extractRuntime(container, archive, arch);
}

/** Fill a runtime volume through a helper container that is created and never started. */
async function fillVolume(volume: string, image: string, archive: string, arch: EditorArch) {
	const helper = await docker.createContainer({
		Image: image,
		Entrypoint: ['true'],
		Cmd: [],
		NetworkDisabled: true,
		Labels: { 'devharbour.editor': 'runtime-helper' },
		HostConfig: { Binds: [`${volume}:${EDITOR_ROOT}`] }
	});
	try {
		await extractRuntime(helper, archive, arch);
	} finally {
		await helper.remove({ force: true }).catch(() => {});
	}
}

/** Make the runtime available in the container and report how. */
async function provideRuntime(session: Internal, arch: EditorArch): Promise<'mounted' | 'copied'> {
	const { spec } = session;
	const marker = `${EDITOR_ROOT}/${runtimeMarker(arch)}`;
	const info = await docker.getContainer(spec.containerId).inspect();
	const mount = (info.Mounts ?? []).find((item) => item.Destination === EDITOR_ROOT);
	const present = async () =>
		(await execCapture(spec.containerId, ['sh', '-c', 'test -e "$0"', marker], asUser(spec)))
			.code === 0;
	if (await present()) {
		step(
			session,
			1,
			mount ? 'Editor runtime found (read-only mount)' : 'Editor runtime found (copied earlier)'
		);
		return mount ? 'mounted' : 'copied';
	}
	if (mount && (mount.Type !== 'volume' || !mount.Name))
		throw new StartError(`Another mount occupies ${EDITOR_ROOT} in this container.`);
	step(session, 1, 'Download the editor runtime');
	const archive = await runtimeArchive(arch).catch((cause) => {
		console.error('[editor] Runtime download failed:', cause instanceof Error ? cause.message : '');
		throw new StartError(
			'Cannot download the editor runtime. Check the network access of DevHarbour.'
		);
	});
	try {
		if (mount?.Name) {
			step(session, 1, 'Fill the editor runtime volume');
			await once(`volume:${mount.Name}:${arch}`, () =>
				fillVolume(mount.Name as string, info.Image, archive, arch)
			);
		} else {
			step(session, 1, 'Copy the editor runtime into the container');
			await once(`container:${spec.containerId}`, () =>
				fillContainer(spec.containerId, archive, arch)
			);
		}
	} catch (cause) {
		console.error('[editor] Runtime copy failed:', cause instanceof Error ? cause.message : '');
		throw new StartError(
			'Cannot copy the editor runtime into this container. Its file system may be read-only or full.'
		);
	}
	if (!(await present()))
		throw new StartError('The editor runtime is incomplete in this container.');
	step(
		session,
		1,
		mount
			? 'Editor runtime volume filled (read-only mount)'
			: 'Editor runtime copied into the container'
	);
	return mount ? 'mounted' : 'copied';
}

/** True when a process accepts connections on the session socket. */
async function alive(session: Internal): Promise<boolean> {
	const result = await execCapture(
		session.spec.containerId,
		[session.node, '-e', ALIVE, session.socketPath],
		asUser(session.spec, 8000)
	);
	return result.code === 0;
}

/** Count editor connections, and record when the last one closed. */
function countClient(session: Internal, change: number) {
	session.view.clients = Math.max(0, session.view.clients + change);
	if (session.view.clients === 0) session.view.idleSince = Date.now();
	else delete session.view.idleSince;
}

/** Compare the key header of the first request without a timing side channel. */
function authorized(lines: string[], key: string): boolean {
	const prefix = `${EDITOR_KEY_HEADER}:`;
	const line = lines.find((item) => item.toLowerCase().startsWith(prefix));
	if (!line) return false;
	const given = Buffer.from(line.slice(prefix.length).trim());
	const wanted = Buffer.from(key);
	return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** Join one accepted connection to a relay process in the container. */
async function relay(session: Internal, socket: Socket, head: Buffer, upgrade: boolean) {
	const refuse = () =>
		socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
	let pipe;
	try {
		pipe = await execPipe(
			session.spec.containerId,
			[session.node, '-e', RELAY, session.socketPath],
			asUser(session.spec)
		);
	} catch {
		refuse();
		return;
	}
	const { connection, output } = pipe;
	if (socket.destroyed || session.removed) {
		connection.destroy();
		socket.destroy();
		return;
	}
	if (upgrade) countClient(session, 1);
	socket.once('close', () => {
		connection.destroy();
		if (upgrade) countClient(session, -1);
	});
	connection.once('error', () => socket.destroy());
	output.once('error', () => socket.destroy());
	connection.write(head);
	socket.pipe(connection);
	output.pipe(socket);
	socket.resume();
}

/** Read the first request head, check its key, then pass the connection through. */
function accept(session: Internal, socket: Socket) {
	session.sockets.add(socket);
	socket.once('close', () => session.sockets.delete(socket));
	socket.on('error', () => socket.destroy());
	let head = Buffer.alloc(0);
	const timer = setTimeout(() => socket.destroy(), 15_000);
	socket.once('close', () => clearTimeout(timer));
	const read = (chunk: Buffer) => {
		head = Buffer.concat([head, chunk]);
		const end = head.indexOf('\r\n\r\n');
		if (end < 0) {
			if (head.length > HEAD_LIMIT) socket.destroy();
			return;
		}
		clearTimeout(timer);
		socket.off('data', read);
		socket.pause();
		const lines = head.subarray(0, end).toString('latin1').split('\r\n');
		if (session.view.state !== 'running' || !authorized(lines, session.key)) {
			socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
			return;
		}
		const upgrade = lines.some((line) => /^upgrade:\s*websocket\s*$/i.test(line));
		void relay(session, socket, head, upgrade);
	};
	socket.on('data', read);
}

/** Open the loopback bridge on a free port. */
async function listen(session: Internal) {
	const server = createServer((socket) => accept(session, socket));
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	session.port = (server.address() as AddressInfo).port;
	session.server = server;
}

/** Close the bridge and forget the session. The process in the container is not touched. */
function remove(session: Internal) {
	if (session.removed) return;
	session.removed = true;
	if (session.monitor) clearInterval(session.monitor);
	session.server?.close();
	for (const socket of session.sockets) socket.destroy();
	if (state.sessions.get(session.view.id) === session) state.sessions.delete(session.view.id);
}

/** Install the requested extensions from Open VSX, one after the other. */
async function installExtensions(session: Internal, launcher: string) {
	for (const extension of session.view.extensions) {
		if (session.removed) return;
		const result = await execCapture(
			session.spec.containerId,
			[launcher, '--install-extension', extension.id],
			asUser(session.spec, 180_000)
		).catch(() => undefined);
		extension.state = result?.code === 0 ? 'installed' : 'unavailable';
	}
}

/** Run the start sequence. Every failure ends in the `failed` state with a safe message. */
async function launch(session: Internal) {
	const { spec, view } = session;
	try {
		step(session, 0);
		const probe = await execCapture(spec.containerId, ['sh', '-c', PROBE], asUser(spec));
		const [machine, uid, name, libc] = probe.stdout.trim().split('\n');
		if (probe.code !== 0 || !/^\d+$/.test(uid ?? ''))
			throw new StartError('The editor needs a POSIX shell in this container.');
		if (libc === 'musl') throw new StartError('Alpine image. code-server needs glibc.');
		const arch = editorArch(machine);
		if (!arch) throw new StartError('code-server has no release for the CPU of this container.');
		view.user = /^[A-Za-z0-9_.-]{1,64}$/.test(name ?? '') ? name : uid;
		session.socketPath = `/tmp/.devharbour-editor-${uid}/code-server.sock`;
		const root = runtimePath(arch);
		session.node = `${root}/lib/node`;

		step(session, 1);
		view.runtime = await provideRuntime(session, arch);
		const version = await execCapture(spec.containerId, [session.node, '--version'], asUser(spec));
		if (version.code !== 0)
			throw new StartError('The editor runtime does not run in this container.');

		step(session, 2, `Start code-server as ${view.user}`);
		if (!(await alive(session))) {
			await execDetached(
				spec.containerId,
				['sh', '-c', START, `${root}/bin/code-server`, String(view.idleMinutes * 60)],
				asUser(spec)
			);
			const deadline = Date.now() + 45_000;
			while (!(await alive(session))) {
				if (session.removed) return;
				if (Date.now() > deadline)
					throw new StartError(
						`code-server did not start. See /tmp/.devharbour-editor-${uid}/code-server.log in the container.`
					);
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
		}

		step(session, 3);
		await listen(session);
		if (session.removed) return;
		view.steps = view.steps.map((item) => ({ ...item, state: 'done' as EditorStepState }));
		view.state = 'running';
		view.idleSince = Date.now();
		session.monitor = setInterval(() => {
			alive(session)
				.then((running) => {
					if (!running) remove(session);
				})
				.catch(() => {
					// A failed Docker call says nothing about code-server. Check again later.
				});
		}, 20_000);
		session.monitor.unref();
		void installExtensions(session, `${root}/bin/code-server`);
	} catch (cause) {
		if (session.removed) return;
		if (!(cause instanceof StartError))
			console.error('[editor] Start failed:', cause instanceof Error ? cause.message : 'unknown');
		view.state = 'failed';
		view.message =
			cause instanceof StartError
				? cause.message
				: 'The editor did not start. Check the DevHarbour log.';
		view.steps = view.steps.map((item) =>
			item.state === 'active' ? { ...item, state: 'failed' as EditorStepState } : item
		);
	}
}

/** Public copies of all sessions, oldest first. */
export function listEditors(): EditorSession[] {
	return [...state.sessions.values()].map((session) => structuredClone(session.view));
}

/** Public copy of one session. */
export function editorSession(id: string): EditorSession | undefined {
	const session = state.sessions.get(id);
	return session ? structuredClone(session.view) : undefined;
}

/**
 * Return the session of the container, or start one. A failed session of the same
 * container is replaced. The caller has validated the container against live Docker state.
 */
export function startEditor(spec: EditorSpec): EditorSession {
	for (const session of state.sessions.values()) {
		if (session.spec.containerId !== spec.containerId) continue;
		if (session.view.state !== 'failed') return structuredClone(session.view);
		remove(session);
	}
	if (state.sessions.size >= MAX_SESSIONS)
		throw new Error(`Stop an editor first. DevHarbour runs at most ${MAX_SESSIONS} editors.`);
	const extensions = [...new Set(spec.extensions)]
		.filter(
			(id) => /^[A-Za-z0-9][A-Za-z0-9-]*\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && id.length <= 128
		)
		.slice(0, MAX_EXTENSIONS);
	const session: Internal = {
		view: {
			id: randomBytes(32).toString('hex'),
			kind: spec.kind,
			containerId: spec.containerId,
			containerName: spec.containerName,
			title: spec.title,
			user: spec.user ?? '',
			folder: spec.folder,
			runtime: 'copied',
			state: 'starting',
			steps: STEPS.map((text) => ({ text, state: 'pending' as EditorStepState })),
			extensions: extensions.map((id) => ({ id, state: 'pending' as const })),
			startedAt: Date.now(),
			clients: 0,
			idleMinutes: editorIdleMinutes()
		},
		spec,
		key: randomBytes(32).toString('base64url'),
		port: 0,
		sockets: new Set(),
		socketPath: '',
		node: '',
		removed: false
	};
	state.sessions.set(session.view.id, session);
	void launch(session);
	return structuredClone(session.view);
}

/** Stop code-server in the container and close the bridge. */
export async function stopEditor(id: string): Promise<boolean> {
	const session = state.sessions.get(id);
	if (!session) return false;
	remove(session);
	await execCapture(
		session.spec.containerId,
		['sh', '-c', STOP],
		asUser(session.spec, 10_000)
	).catch(() => undefined);
	return true;
}

/** Close every bridge at shutdown. Editors keep running until their idle time ends. */
export function closeEditorBridges() {
	for (const session of [...state.sessions.values()]) remove(session);
}

/** Present a running session to the service gateway as a loopback-published service. */
export function inspectEditor(id: string) {
	const session = state.sessions.get(id);
	if (!session || session.view.state !== 'running' || !session.port) return undefined;
	return {
		Id: session.view.id,
		State: { Running: true },
		NetworkSettings: {
			Ports: {
				[`${EDITOR_SERVICE_PORT}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: String(session.port) }]
			}
		}
	};
}

/** The header that lets the gateway through the bridge of this session. */
export function editorUpstreamHeaders(id: string): Record<string, string> | undefined {
	const session = state.sessions.get(id);
	return session ? { [EDITOR_KEY_HEADER]: session.key } : undefined;
}

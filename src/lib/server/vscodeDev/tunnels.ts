/**
 * VS Code tunnels. One session is one `code tunnel` process in one container. DevHarbour
 * starts it on demand from the pinned CLI and controls it only through `docker exec`. The
 * process makes outbound connections to the Microsoft tunnel service. DevHarbour carries
 * no editor traffic and publishes no port.
 *
 * The CLI keeps its sign-in and its log in `.devharbour/vscode-cli` in the home directory
 * of its user. The process keeps running when DevHarbour stops, and a later start finds
 * and reuses it.
 */
import { randomBytes } from 'node:crypto';
import docker from '../docker.js';
import type { EditorStepState } from '../../editorTypes.js';
import {
	parseDeviceCode,
	parseTunnelStatus,
	tunnelFailure,
	tunnelName,
	tunnelUrl,
	type TunnelSession,
	type TunnelStatus
} from '../../vscodeDevTypes.js';
import { execCapture, execDetached, type ExecOptions } from '../editor/exec.js';
import { ProvideError, providePart } from '../editor/provide.js';
import { editorArch } from '../editor/runtime.js';
import type { EditorSpec } from '../editor/sessions.js';
import { cliPart, cliPath } from './cli.js';

const MAX_TUNNELS = 10;
/** Time for the operator to confirm the device code. GitHub ends a device code after 15 minutes. */
const SIGN_IN_MS = 15 * 60_000;
/** Time for the CLI to connect when it needs no sign-in. */
const CONNECT_MS = 90_000;
const LOG_HINT = '.devharbour/vscode-cli/tunnel.log in the home directory of the user';

interface Internal {
	view: TunnelSession;
	spec: EditorSpec;
	/** Absolute path of the `code` program in the container. Empty before the check. */
	code: string;
	monitor?: ReturnType<typeof setInterval>;
	removed: boolean;
}

/** One reading of the tunnel process, its status and the end of its log. */
interface Reading {
	alive: boolean;
	status?: TunnelStatus;
	log: string;
}

/** A failure with a message that is safe to show to the operator. */
class StartError extends Error {}

const shared = globalThis as typeof globalThis & {
	__devharbourTunnels?: Map<string, Internal>;
};
const sessions = (shared.__devharbourTunnels ??= new Map());

const STEPS = [
	'Check the container',
	'Provide the VS Code CLI',
	'Start the tunnel',
	'Sign in with GitHub',
	'Connect to vscode.dev'
];

/**
 * Every script computes the CLI data directory from the home directory of its user. The
 * command line of a script must not contain the directory, because the scripts find the
 * tunnel processes by that text. For that reason the directory is not an argument, and
 * the empty quotes split its name in the script text.
 */
const DIR = 'h="${HOME:-/}"; d="${h%/}/.devharbour/vscode""-cli"';

/** Print the CPU, the user ID, the user name and the CLI data directory, one per line. */
const PROBE = [
	// `id -un` prints the number and fails for a user ID without an account. Print one line.
	'uname -m; id -u; n=$(id -un 2>/dev/null) || n=$(id -u); echo "$n"',
	DIR,
	'umask 077; mkdir -p "$d" 2>/dev/null && [ -w "$d" ] && echo "$d"'
].join('; ');

/**
 * Start the tunnel. `$0` is the CLI, `$1` the tunnel name and `$2` the folder. The shell
 * replaces itself with the CLI. The caller passes the license option only after the
 * operator accepted the terms in DevHarbour.
 */
const START = [
	DIR,
	'umask 077',
	'cd "$2" 2>/dev/null || cd /',
	': > "$d/tunnel.log"',
	'exec "$0" tunnel --cli-data-dir "$d" --accept-server-license-terms --name "$1" >> "$d/tunnel.log" 2>&1'
].join('; ');

/** Print `alive` or `dead`, the status line of the CLI, a separator and the end of the log. */
const POLL = [
	DIR,
	'a=dead',
	'for f in /proc/[0-9]*/cmdline; do ' +
		'if grep -qaF -- "$d" "$f" 2>/dev/null && grep -qaF -- "--accept-server-license-terms" "$f" 2>/dev/null; ' +
		'then a=alive; break; fi; done',
	'echo "$a"',
	'"$0" tunnel --cli-data-dir "$d" status 2>/dev/null | tail -n 1',
	'echo; echo ---',
	'tail -c 6000 "$d/tunnel.log" 2>/dev/null'
].join('; ');

/**
 * Stop the tunnel. Ask the CLI first, then end every process of this user whose command
 * line names the CLI data directory: the CLI and the VS Code Server that it started.
 * TERM follows after one second and KILL after six seconds.
 */
const STOP = [
	DIR,
	'"$0" tunnel --cli-data-dir "$d" kill >/dev/null 2>&1',
	'left() { for f in /proc/[0-9]*/cmdline; do q=${f#/proc/}; q=${q%/cmdline}; ' +
		'if grep -qaF -- "$d" "$f" 2>/dev/null; then echo "$q"; fi; done; }',
	'i=0',
	'while [ "$i" -lt 6 ]; do p=$(left); [ -z "$p" ] && exit 0; ' +
		'[ "$i" -ge 1 ] && kill $p 2>/dev/null; sleep 1; i=$((i+1)); done',
	'kill -9 $(left) 2>/dev/null',
	'exit 0'
].join('; ');

/** Unregister the tunnel from the account, then sign the CLI out. Keep the sign-in when the first step fails. */
const REMOVE = [
	DIR,
	'"$0" tunnel --cli-data-dir "$d" unregister >/dev/null 2>&1 || exit 1',
	'"$0" tunnel --cli-data-dir "$d" user logout >/dev/null 2>&1',
	'rm -f "$d/tunnel.log"',
	'exit 0'
].join('; ');

/** Options of every command that runs as the tunnel user. */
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

/** Replace the text of one step. */
function label(session: Internal, index: number, text: string) {
	session.view.steps = session.view.steps.map((item, position) =>
		position === index ? { ...item, text } : item
	);
}

/** Read the process, the status and the log of the tunnel in one command. */
async function poll(session: Internal): Promise<Reading> {
	const result = await execCapture(
		session.spec.containerId,
		['sh', '-c', POLL, session.code],
		asUser(session.spec, 20_000)
	);
	const separator = result.stdout.indexOf('\n---\n');
	const head = separator < 0 ? result.stdout : result.stdout.slice(0, separator);
	const lines = head.split('\n');
	return {
		alive: lines[0] === 'alive',
		status: parseTunnelStatus(lines.slice(1).join('\n')),
		log: separator < 0 ? '' : result.stdout.slice(separator + 5)
	};
}

/** True when Docker reports the container as running. */
function containerRuns(id: string): Promise<boolean> {
	return docker
		.getContainer(id)
		.inspect()
		.then((info) => Boolean(info.State?.Running))
		.catch(() => false);
}

/** Forget the session. The process in the container is not touched. */
function remove(session: Internal) {
	if (session.removed) return;
	session.removed = true;
	if (session.monitor) clearInterval(session.monitor);
	if (sessions.get(session.view.id) === session) sessions.delete(session.view.id);
}

/** End the tunnel processes in the container. */
async function halt(session: Internal) {
	if (!session.code) return;
	await execCapture(
		session.spec.containerId,
		['sh', '-c', STOP, session.code],
		asUser(session.spec, 20_000)
	).catch(() => undefined);
}

/** Record the connected tunnel and watch it. A tunnel that ends leaves the list. */
function settle(session: Internal, status: TunnelStatus, asked: boolean) {
	const { view, spec } = session;
	view.name = status.name ?? view.name;
	view.url = tunnelUrl(view.name, spec.folder);
	view.connected = true;
	delete view.signIn;
	label(session, 3, asked ? 'Signed in with GitHub' : 'GitHub sign-in found');
	view.steps = view.steps.map((item) => ({ ...item, state: 'done' as EditorStepState }));
	view.state = 'running';
	session.monitor = setInterval(() => {
		poll(session)
			.then((reading) => {
				if (!reading.alive && !reading.status?.running) remove(session);
				else view.connected = Boolean(reading.status?.connected);
			})
			.catch(async () => {
				// A failed Docker call says nothing about the tunnel while the container runs.
				if (!(await containerRuns(spec.containerId))) remove(session);
			});
	}, 20_000);
	session.monitor.unref();
}

/**
 * Follow the tunnel process until it has a connection to the tunnel service. The CLI
 * writes a device code when it has no valid sign-in. The view shows that code until the
 * CLI reports the creation of the tunnel.
 */
async function connect(session: Internal) {
	const { view } = session;
	const started = Date.now();
	let asked = false;
	let deadline = started + CONNECT_MS;
	for (;;) {
		if (session.removed) return;
		const reading = await poll(session);
		if (session.removed) return;
		if (reading.status?.connected) return settle(session, reading.status, asked);
		const signIn = parseDeviceCode(reading.log);
		if (signIn) {
			if (!asked) deadline = Date.now() + SIGN_IN_MS;
			asked = true;
			view.signIn = signIn;
			step(session, 3);
		} else if (/Creating tunnel with the name/.test(reading.log)) {
			if (view.signIn) deadline = Date.now() + CONNECT_MS;
			delete view.signIn;
			step(session, 4);
			label(session, 3, asked ? 'Signed in with GitHub' : 'GitHub sign-in found');
		}
		if (!reading.alive && !reading.status?.running && Date.now() - started > 3000) {
			const reason = tunnelFailure(reading.log);
			if (!reason) throw new StartError(`The tunnel process ended. See ${LOG_HINT}.`);
			// The static CLI finds no certificate store in some minimal images.
			const hint = /error sending request/.test(reason)
				? ' The container needs outbound HTTPS access and CA certificates.'
				: '';
			throw new StartError(`The tunnel did not start: ${reason}.${hint}`);
		}
		if (Date.now() > deadline) {
			await halt(session);
			throw new StartError(
				view.signIn
					? 'The sign-in ended without a GitHub confirmation.'
					: `The tunnel did not connect in time. See ${LOG_HINT}.`
			);
		}
		await new Promise((resolve) => setTimeout(resolve, 1500));
	}
}

/** Run the start sequence. Every failure ends in the `failed` state with a safe message. */
async function launch(session: Internal) {
	const { spec, view } = session;
	try {
		step(session, 0);
		const probe = await execCapture(spec.containerId, ['sh', '-c', PROBE], asUser(spec));
		const [machine, uid, name, directory] = probe.stdout.trim().split('\n');
		if (!/^\d+$/.test(uid ?? ''))
			throw new StartError('The tunnel needs a POSIX shell in this container.');
		view.user = /^[A-Za-z0-9_.-]{1,64}$/.test(name ?? '') ? name : uid;
		if (!directory)
			throw new StartError(
				`The user ${view.user} has no writable home directory in this container.`
			);
		const arch = editorArch(machine);
		if (!arch)
			throw new StartError('The VS Code CLI has no release for the CPU of this container.');
		const code = cliPath(arch);

		step(session, 1);
		await providePart(spec.containerId, cliPart(arch), asUser(spec), (text) =>
			step(session, 1, text)
		).catch((cause) => {
			throw cause instanceof ProvideError ? new StartError(cause.message) : cause;
		});
		const version = await execCapture(spec.containerId, [code, '--version'], asUser(spec));
		if (version.code !== 0) throw new StartError('The VS Code CLI does not run in this container.');
		session.code = code;
		if (session.removed) return;

		step(session, 2);
		const reading = await poll(session);
		if (reading.alive || reading.status?.running) step(session, 2, 'Tunnel process found');
		else
			await execDetached(
				spec.containerId,
				['sh', '-c', START, code, view.name, spec.folder],
				asUser(spec)
			);
		await connect(session);
	} catch (cause) {
		if (session.removed) return;
		if (!(cause instanceof StartError))
			console.error(
				'[vscode.dev] Start failed:',
				cause instanceof Error ? cause.message : 'unknown'
			);
		view.state = 'failed';
		delete view.signIn;
		view.message =
			cause instanceof StartError
				? cause.message
				: 'The tunnel did not start. Check the DevHarbour log.';
		view.steps = view.steps.map((item) =>
			item.state === 'active' ? { ...item, state: 'failed' as EditorStepState } : item
		);
	}
}

/** Public copies of all sessions, oldest first. */
export function listTunnels(): TunnelSession[] {
	return [...sessions.values()].map((session) => structuredClone(session.view));
}

/** Public copy of one session. */
export function tunnelSession(id: string): TunnelSession | undefined {
	const session = sessions.get(id);
	return session ? structuredClone(session.view) : undefined;
}

/** Forget every session, for a shutdown and for tests. The tunnels keep running. */
export function forgetTunnels() {
	for (const session of [...sessions.values()]) remove(session);
}

/**
 * Return the session of the container, or start one. A failed session of the same
 * container is replaced. The caller has validated the container against live Docker state
 * and has checked that the operator accepted the terms.
 */
export function startTunnel(spec: EditorSpec): TunnelSession {
	for (const session of sessions.values()) {
		if (session.spec.containerId !== spec.containerId) continue;
		if (session.view.state !== 'failed') return structuredClone(session.view);
		remove(session);
	}
	if (sessions.size >= MAX_TUNNELS)
		throw new Error(`Stop a tunnel first. DevHarbour runs at most ${MAX_TUNNELS} tunnels.`);
	const session: Internal = {
		view: {
			id: randomBytes(32).toString('hex'),
			kind: spec.kind,
			containerId: spec.containerId,
			containerName: spec.containerName,
			title: spec.title,
			user: spec.user ?? '',
			folder: spec.folder,
			name: tunnelName(spec.title, spec.containerId),
			state: 'starting',
			steps: STEPS.map((text) => ({ text, state: 'pending' as EditorStepState })),
			connected: false,
			startedAt: Date.now()
		},
		spec,
		code: '',
		removed: false
	};
	sessions.set(session.view.id, session);
	void launch(session);
	return structuredClone(session.view);
}

/**
 * Stop the tunnel of a session. With `unregister`, also remove the tunnel from the
 * account and sign the CLI out. Undefined: no such session. `unregistered` is false when
 * the CLI could not remove the registration; the sign-in then stays for another attempt.
 */
export async function stopTunnel(
	id: string,
	unregister = false
): Promise<{ unregistered: boolean } | undefined> {
	const session = sessions.get(id);
	if (!session) return undefined;
	remove(session);
	if (!session.code) return { unregistered: false };
	await halt(session);
	if (!unregister) return { unregistered: false };
	const result = await execCapture(
		session.spec.containerId,
		['sh', '-c', REMOVE, session.code],
		asUser(session.spec, 45_000)
	).catch(() => undefined);
	return { unregistered: result?.code === 0 };
}

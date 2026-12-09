/**
 * Install Dev Bootstrap from the dashboard.
 *
 * The installer is the bundled `tern-dev-bootstrap` hook, the same script that the
 * container entrypoint runs at startup. It clones Dev Bootstrap with the forwarded SSH
 * agent and strict host-key checking, then runs its `install.sh`. DevHarbour runs it in a
 * persistent terminal session as the dashboard user. The checks below only explain what
 * the installer needs; the installer checks again and stops with a clear message.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createPersistentSession, listPersistentSessions } from './terminal.js';
import { devbootstrapEnv, DevbootstrapError } from './devbootstrapApi.js';
import type { InstallCheck, InstallPreflight } from '$lib/guidedBootstrap';

const REPOSITORY = 'git@gitlab.com:TernDev/common/dev-bootstrap.git';
const INSTALL_SESSION_NAME = 'Install Dev Bootstrap';
const CHECK_TIMEOUT_MS = 5_000;

/** The installer script: `DEVBOOTSTRAP_INSTALLER`, the image copy, or the source tree copy. */
export function installerPath(): string | undefined {
	const candidates = [
		process.env.DEVBOOTSTRAP_INSTALLER,
		'/opt/dashboard/plugins/tern-dev-bootstrap.sh',
		join(process.cwd(), 'plugins', 'tern-dev-bootstrap.sh')
	];
	return candidates.find((path): path is string => !!path && existsSync(path));
}

function installDir(): string {
	return join(process.env.HOME || homedir(), '.devbootstrap');
}

/** Run a short check command. Resolve with its exit code and output, never reject. */
function probe(file: string, args: string[]): Promise<{ code: number; out: string }> {
	return new Promise((resolve) => {
		execFile(
			file,
			args,
			{ env: devbootstrapEnv(), timeout: CHECK_TIMEOUT_MS, encoding: 'utf8' },
			(error, stdout, stderr) => {
				const code = error ? (typeof error.code === 'number' ? error.code : 127) : 0;
				resolve({ code, out: `${stdout}${stderr}`.trim() });
			}
		);
	});
}

async function checkGit(): Promise<InstallCheck> {
	const { code, out } = await probe('git', ['--version']);
	return {
		id: 'git',
		label: 'Git',
		ok: code === 0,
		detail: code === 0 ? out : 'git is not on PATH'
	};
}

async function checkPython(): Promise<InstallCheck> {
	const { code, out } = await probe('python3', ['--version']);
	const match = /Python (\d+)\.(\d+)/.exec(out);
	const ok = code === 0 && !!match && (+match[1] > 3 || (+match[1] === 3 && +match[2] >= 9));
	return {
		id: 'python',
		label: 'Python 3.9 or newer',
		ok,
		detail: code === 0 ? out : 'python3 is not on PATH'
	};
}

async function checkAgent(): Promise<InstallCheck> {
	const label = 'SSH key in the agent';
	if (!process.env.SSH_AUTH_SOCK)
		return { id: 'agent', label, ok: false, detail: 'No SSH agent is forwarded to DevHarbour' };
	const { code, out } = await probe('ssh-add', ['-l']);
	if (code !== 0) return { id: 'agent', label, ok: false, detail: out || 'The agent has no keys' };
	// `ssh-add -l` prints "<bits> <fingerprint> <comment> (<type>)" per key.
	const first = out.split('\n')[0].split(' ');
	const type = (first.at(-1) ?? '').replace(/[()]/g, '').toLowerCase();
	const comment = first.slice(2, -1).join(' ');
	return { id: 'agent', label, ok: true, detail: [type, comment].filter(Boolean).join(' · ') };
}

/**
 * Report whether `ssh-keygen -F <host>` output holds a host key.
 * A key line has a host field, a key type (`ssh-...`, `ecdsa-...`, `sk-...`) and the key;
 * lines that start with `#` are comments. The host field is not compared: it can be hashed, and `ssh-keygen -F` has
 * already matched the host.
 */
export function hasHostKey(output: string): boolean {
	return output.split('\n').some((line) => {
		const fields = line.trim().split(/\s+/);
		if (fields[0].startsWith('#') || fields.length < 3) return false;
		// A marker such as `@cert-authority` can come before the host field.
		const type = fields[0].startsWith('@') ? fields[2] : fields[1];
		return /^(ssh-|ecdsa-|sk-)[a-z0-9@.-]+$/.test(type ?? '');
	});
}

async function checkKnownHost(): Promise<InstallCheck> {
	const label = 'gitlab.com in known_hosts';
	const user = await probe('ssh-keygen', ['-F', 'gitlab.com']);
	const system =
		user.code === 0
			? user
			: await probe('ssh-keygen', ['-F', 'gitlab.com', '-f', '/etc/ssh/ssh_known_hosts']);
	// `ssh-keygen -F` exits 0 only when it finds the host.
	const ok = system.code === 0 && hasHostKey(system.out);
	return {
		id: 'known_hosts',
		label,
		ok,
		detail: ok ? 'Host key is trusted' : 'Add the GitLab host key before you install'
	};
}

function checkLocation(): InstallCheck {
	const free = !existsSync(installDir());
	return {
		id: 'location',
		label: 'Install location is free',
		ok: free,
		detail: free ? '~/.devbootstrap does not exist' : '~/.devbootstrap exists'
	};
}

function checkInstaller(): InstallCheck {
	const path = installerPath();
	return {
		id: 'installer',
		label: 'Installer',
		ok: !!path,
		detail: path ?? 'The tern-dev-bootstrap hook is not in this image'
	};
}

/** Every check, in the order the operator reads them. */
export async function installPreflight(): Promise<InstallPreflight> {
	const checks = await Promise.all([
		checkGit(),
		checkPython(),
		checkAgent(),
		checkKnownHost(),
		Promise.resolve(checkLocation()),
		Promise.resolve(checkInstaller())
	]);
	return {
		installed: existsSync(installDir()),
		installPath: '~/.devbootstrap',
		repository: REPOSITORY,
		checks,
		ready: checks.every((c) => c.ok)
	};
}

/** Start the installer in a terminal session and return the session ID. */
export async function startInstall(): Promise<string> {
	const preflight = await installPreflight();
	if (preflight.installed)
		throw new DevbootstrapError('invalid_request', 'Dev Bootstrap is already installed.');
	if (!preflight.ready)
		throw new DevbootstrapError('invalid_request', 'Install needs every check to pass.');
	if (listPersistentSessions('bootstrap').some((s) => s.name === INSTALL_SESSION_NAME))
		throw new DevbootstrapError('invalid_request', 'The installer is running.');
	const id = randomUUID();
	const installer = installerPath() as string;
	createPersistentSession(id, undefined, process.env.HOME || homedir(), {
		name: INSTALL_SESSION_NAME,
		kind: 'bootstrap',
		executable: { file: '/bin/bash', args: [installer] }
	});
	return id;
}

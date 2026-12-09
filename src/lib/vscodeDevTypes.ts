/**
 * Client-safe shapes of the vscode.dev tunnel, and the pure functions that read the output
 * of the VS Code CLI. The server never sends a token.
 */
import type { EditorKind, EditorStep } from './editorTypes.js';

export type TunnelState = 'starting' | 'running' | 'failed';

/** The GitHub device sign-in that the CLI waits for. */
export interface TunnelSignIn {
	url: string;
	code: string;
}

export interface TunnelSession {
	id: string;
	kind: EditorKind;
	/** Full Docker ID of the container that runs the tunnel. */
	containerId: string;
	containerName: string;
	/** Display name: the project or the Compose service. */
	title: string;
	/** The user that the tunnel runs as, as `id -un` reports it. */
	user: string;
	/** The folder that vscode.dev opens. */
	folder: string;
	/** Name of the tunnel in the GitHub account. */
	name: string;
	state: TunnelState;
	steps: EditorStep[];
	/** Reason of a failed start. */
	message?: string;
	/** Present while the CLI waits for the GitHub device sign-in. */
	signIn?: TunnelSignIn;
	/** The vscode.dev address of the folder. Present while the tunnel runs. */
	url?: string;
	/** False while a running tunnel has no connection to the tunnel service. */
	connected: boolean;
	startedAt: number;
}

export interface VscodeDevStatus {
	/** False unless the deployment sets `VSCODE_DEV_ENABLED=1`. */
	enabled: boolean;
	/** True after the operator accepted the terms in this DevHarbour. */
	accepted: boolean;
	/** Version of the pinned VS Code CLI. */
	version: string;
	tunnels: TunnelSession[];
}

export const VSCODE_DEV_DISABLED =
	'vscode.dev is not enabled in this deployment. Start DevHarbour with VSCODE_DEV_ENABLED=1.';
export const GITHUB_DEVICE_URL = 'https://github.com/login/device';

/**
 * Name of the tunnel of one container: `dh-`, at most 12 characters of the container
 * name, a hyphen, and 4 characters of the container ID. VS Code allows 20 characters of
 * letters, digits, underscores and hyphens.
 */
export function tunnelName(containerName: string, containerId: string): string {
	const part = containerName
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+/, '')
		.slice(0, 12)
		.replace(/-+$/, '');
	return part ? `dh-${part}-${containerId.slice(0, 4)}` : `dh-${containerId.slice(0, 12)}`;
}

/** The vscode.dev address of a folder behind a tunnel. */
export function tunnelUrl(name: string, folder: string): string {
	const path = folder.split('/').map(encodeURIComponent).join('/');
	return `https://vscode.dev/tunnel/${encodeURIComponent(name)}${path}`;
}

/**
 * Find the device code that the CLI waits for. The CLI writes one line per code. A code is
 * used when the CLI reports the creation of the tunnel after it.
 */
export function parseDeviceCode(log: string): TunnelSignIn | undefined {
	const pattern =
		/log into https:\/\/github\.com\/login\/device and use code ([A-Z0-9]{4}-[A-Z0-9]{4})\b/g;
	let last: RegExpExecArray | undefined;
	for (let match = pattern.exec(log); match; match = pattern.exec(log)) last = match;
	if (!last || /Creating tunnel with the name/.test(log.slice(last.index))) return undefined;
	return { url: GITHUB_DEVICE_URL, code: last[1] };
}

/** What `code tunnel status` reports. */
export interface TunnelStatus {
	/** A tunnel process answers in this CLI data directory. */
	running: boolean;
	/** The tunnel has a connection to the tunnel service. */
	connected: boolean;
	name?: string;
}

/** Read the JSON line of `code tunnel status`. Undefined: the output is not a status. */
export function parseTunnelStatus(output: string): TunnelStatus | undefined {
	const line = output
		.split('\n')
		.map((item) => item.trim())
		.reverse()
		.find((item) => item.startsWith('{'));
	if (!line) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (typeof parsed !== 'object' || parsed === null || !('tunnel' in parsed)) return undefined;
	const tunnel = parsed.tunnel as { name?: unknown; tunnel?: unknown } | null;
	if (!tunnel) return { running: false, connected: false };
	const name =
		typeof tunnel.name === 'string' && /^[\w-]{1,20}$/.test(tunnel.name) ? tunnel.name : undefined;
	return { running: true, connected: tunnel.tunnel === 'Connected', ...(name ? { name } : {}) };
}

/**
 * The last error line of the CLI log, as plain text of limited length. Undefined: the log
 * has no error line.
 */
export function tunnelFailure(log: string): string | undefined {
	const line = log
		.split('\n')
		.map((item) => item.replace(/\r/g, '').trim())
		.reverse()
		.find((item) => /^\[[^\]]*\] (error|critical) /.test(item) && !/token/i.test(item));
	if (!line) return undefined;
	const text = line
		.replace(/^\[[^\]]*\] (error|critical) /, '')
		.replace(/[^\x20-\x7e]/g, ' ')
		.trim()
		.slice(0, 300);
	return text || undefined;
}

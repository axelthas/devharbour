/** Client-safe shapes of the embedded editor. The server never sends keys, ports or socket paths. */

export type EditorKind = 'devcontainer' | 'container' | 'workspace';
export type EditorState = 'starting' | 'running' | 'failed';
export type EditorStepState = 'pending' | 'active' | 'done' | 'failed';

/** One line of the start progress that the operator sees. */
export interface EditorStep {
	text: string;
	state: EditorStepState;
}

/** One extension that devcontainer.json requests, and the result of its Open VSX installation. */
export interface EditorExtension {
	id: string;
	state: 'pending' | 'installed' | 'unavailable';
}

export interface EditorSession {
	id: string;
	kind: EditorKind;
	/** Full Docker ID of the container that runs code-server. */
	containerId: string;
	containerName: string;
	/** Display name: the project, the Compose service, or "Workspace". */
	title: string;
	/** The user that code-server runs as, as `id -un` reports it. */
	user: string;
	/** The folder that the editor opens when the operator gives no folder. */
	folder: string;
	/** `mounted`: read-only runtime volume. `copied`: runtime copied into the container. */
	runtime: 'mounted' | 'copied';
	state: EditorState;
	steps: EditorStep[];
	/** Reason of a failed start. It contains no Docker or upstream error text. */
	message?: string;
	extensions: EditorExtension[];
	startedAt: number;
	/** Open editor connections (WebSockets) through DevHarbour. */
	clients: number;
	/** Time of the last disconnect while no client is connected. */
	idleSince?: number;
	idleMinutes: number;
}

export interface EditorStatus {
	/** False when this deployment cannot give the editor an isolated origin. */
	available: boolean;
	reason?: string;
	version: string;
	sessions: EditorSession[];
}

/** Result of the frame resolver, in the same shape as the service dock resolver. */
export interface EditorViewer {
	target?: string;
	reason?: string;
}

export const EDITOR_UNAVAILABLE =
	'The editor needs an isolated origin. In Settings, configure Tailscale access or enable Local app viewing.';

/** Folder paths go into a URL and a shell argument; accept a plain absolute path only. */
export function validEditorFolder(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length <= 1024 &&
		// eslint-disable-next-line no-control-regex -- rejecting control characters is the purpose of this check
		/^\/[^\0-\x1f\x7f\\]*$/.test(value) &&
		!value.split('/').some((part) => part === '.' || part === '..')
	);
}

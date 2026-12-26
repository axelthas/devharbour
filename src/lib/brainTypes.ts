/**
 * Client-safe shapes for Brain shell access: an operator grants an MCP client (ClickUp Brain)
 * shell access to one running container at a time. Server modules and components share them.
 */

/** How serious one resource reachable from a container is. `danger` needs explicit acceptance. */
export type BrainExposureLevel = 'info' | 'warning' | 'danger';

export interface BrainExposure {
	level: BrainExposureLevel;
	message: string;
}

/** `browser`: a headless DevHarbour browser session that the operator signed in; no shell. */
export type BrainTargetKind = 'devcontainer' | 'service' | 'browser';

/** Grant durations that the dashboard offers, in minutes. */
export const BRAIN_GRANT_MINUTES = [15, 60, 240] as const;
export type BrainGrantMinutes = (typeof BRAIN_GRANT_MINUTES)[number];

/**
 * How long an automatic access authorization lasts, in hours. While it lasts, Brain opens and
 * closes its own grants to one container without an operator prompt.
 */
export const BRAIN_AUTO_ACCESS_HOURS = [8, 24, 168] as const;
export type BrainAutoAccessHours = (typeof BRAIN_AUTO_ACCESS_HOURS)[number];

/** Body of POST /api/brain/auto-access: let Brain grant itself access to one container. */
export interface BrainAutoAccessRequest {
	containerId: string;
	/** The `startedAt` value that the operator reviewed */
	startedAt: string;
	hours: BrainAutoAccessHours;
	/** Required when the preview lists a `danger` exposure */
	acceptRisks: boolean;
}

/**
 * One operator decision: Brain may grant itself access to one container until `expiresAt`.
 * The authorization survives container restarts and DevHarbour restarts. A rebuild creates
 * a new container, so the authorization ends.
 */
export interface BrainAutoAccessView {
	id: string;
	/** Short (12 character) container ID */
	containerId: string;
	containerName: string;
	kind: BrainTargetKind;
	user: string;
	workdir?: string;
	composeProject?: string;
	composeService?: string;
	localFolder?: string;
	/** The reach that the operator reviewed and accepted */
	exposure: BrainExposure[];
	createdAt: string;
	expiresAt: string;
	/** The automatic grant that Brain holds now, when it holds one */
	grantId?: string;
	lastAcquiredAt?: string;
	/** Why Brain cannot grant itself access now, for example new reach since the review */
	blocked?: string;
}

/** The dashboard warns the operator this many minutes before a grant ends. */
export const BRAIN_GRANT_WARNING_MINUTES = 5;

/**
 * Brain's request for more time on one grant. A request grants nothing: only the operator
 * extends a grant. `pending` until the operator extends the grant or dismisses the request.
 */
export interface BrainTimeRequest {
	minutes: BrainGrantMinutes;
	/** Why Brain needs the time, in Brain's words */
	reason: string;
	at: string;
	status: 'pending' | 'dismissed';
}

/** Body of PATCH /api/brain/grants/[id]: add `minutes` to the current end of the grant. */
export interface BrainGrantExtension {
	minutes: BrainGrantMinutes;
}

/** What a grant allows, read from live Docker state before the operator confirms it. */
export interface BrainTargetPreview {
	/** Short (12 character) container ID */
	containerId: string;
	containerName: string;
	kind: BrainTargetKind;
	/** Docker `State.StartedAt`. A grant binds to this exact container run. */
	startedAt: string;
	/** User that commands run as */
	user: string;
	/** Where the user comes from, for display */
	userSource: string;
	/** Default working directory for commands, when known */
	workdir?: string;
	composeProject?: string;
	composeService?: string;
	/** Host folder of a devcontainer workspace */
	localFolder?: string;
	exposure: BrainExposure[];
	/** A regular grant includes screenshots and input on this display. */
	displayAccess?: true;
}

/** Body of POST /api/brain/grants. */
export interface BrainGrantRequest {
	containerId: string;
	/** The `startedAt` value that the operator reviewed */
	startedAt: string;
	minutes: BrainGrantMinutes;
	/** Required when the preview lists a `danger` exposure */
	acceptRisks: boolean;
}

/** Body of POST /api/brain/browser: open a signed-in DevHarbour browser for Brain. */
/** Screen sizes the operator can give a Brain browser; the first full-HD size is the default. */
export const BRAIN_BROWSER_SIZES = [
	{ width: 1440, height: 900 },
	{ width: 1920, height: 1080 },
	{ width: 2560, height: 1440 }
] as const;
export type BrainBrowserSize = (typeof BRAIN_BROWSER_SIZES)[number];
export const BRAIN_BROWSER_DEFAULT_SIZE: BrainBrowserSize = BRAIN_BROWSER_SIZES[1];

/** The listed size that matches `value`, or undefined when it is not one of them. */
export function brainBrowserSize(value: unknown): BrainBrowserSize | undefined {
	if (!value || typeof value !== 'object') return undefined;
	const { width, height } = value as Record<string, unknown>;
	return BRAIN_BROWSER_SIZES.find((size) => size.width === width && size.height === height);
}

export interface BrainBrowserGrantRequest {
	/** Browser screen size in CSS pixels; one of BRAIN_BROWSER_SIZES, 1920 x 1080 when omitted */
	size?: { width: number; height: number };
	minutes: BrainGrantMinutes;
	/** Pointer, key and navigation input. Screenshots and recordings are always included. */
	allowInput: boolean;
	/** Dashboard path to open first, such as `/` */
	startPath: string;
	/** Required with `allowInput`: input acts as the operator in DevHarbour */
	acceptRisks: boolean;
}

export interface BrainGrantView extends BrainTargetPreview {
	id: string;
	allowScreenshot?: boolean;
	/** Requires `allowScreenshot`. */
	allowInput?: boolean;
	/** Artifact ID verified when this grant was opened for an artifact runner. */
	artifactId?: string;
	/** The branch of the web app that this grant gives access to. */
	artifactBranch?: string;
	artifactAgent?: 'Brimi';
	/** Display name supplied by the external MCP client, not an authenticated identity. */
	artifactAgentName?: string;
	/** Overall artifact goal reported by the client, when supplied. */
	artifactGoal?: string;
	/** The broader task Brain last supplied for this grant. */
	intent?: string;
	/** Brain's pending request for more time; a dismissed request is not shown */
	timeRequest?: BrainTimeRequest;
	/** Set when Brain granted itself this access from an automatic access authorization */
	autoAccessId?: string;
	createdAt: string;
	expiresAt: string;
	runningExecutions: number;
}

/**
 * `stopping`: termination was requested. `stopped`: the process group is confirmed gone.
 * `stop_unconfirmed`: signals were sent, but the dashboard could not confirm completion.
 */
export type BrainExecutionStatus =
	| 'running'
	| 'stopping'
	| 'exited'
	| 'stopped'
	| 'stop_unconfirmed'
	| 'failed';

/** Who may type into a Brain terminal: Brain (through write_stdin) or the operator. */
export type BrainController = 'brain' | 'operator';

/**
 * `command`: one process per `execute` call, as before. `shell`: one persistent interactive
 * bash that Brain types commands into, so the working directory and variables carry over.
 */
export type BrainExecutionKind = 'command' | 'shell';

/** One command that Brain typed into a shell, for the operator's activity view. */
export interface BrainShellCommandView {
	id: string;
	command: string;
	/** What Brain said the command should accomplish */
	goal?: string;
	status: 'running' | 'exited';
	exitCode?: number;
	/** Working directory after the command */
	cwd?: string;
	startedAt: string;
	endedAt?: string;
}

/** Live state of one persistent Brain shell. */
export interface BrainShellView {
	/** Name that Brain gave the shell, unique among the open shells of one grant */
	name: string;
	/** True after the shell showed its first prompt */
	ready: boolean;
	/** True while a command that Brain typed runs */
	busy: boolean;
	/** Working directory reported at the last prompt */
	cwd?: string;
	/** The running command, or the last command that Brain typed */
	command?: string;
	/** Exit code reported at the last prompt */
	exitCode?: number;
	/** Retained commands that Brain typed, oldest first */
	commands: BrainShellCommandView[];
}

export interface BrainExecutionView {
	id: string;
	grantId: string;
	containerName: string;
	kind: BrainExecutionKind;
	/** The command, or `shell <name>` for a shell */
	command: string;
	/** What Brain said a one-off command should accomplish */
	goal?: string;
	/** Set for a shell */
	shell?: BrainShellView;
	user: string;
	workdir?: string;
	interactive: boolean;
	controller: BrainController;
	status: BrainExecutionStatus;
	exitCode?: number;
	error?: string;
	stopReason?: string;
	startedAt: string;
	endedAt?: string;
}

/** Server message on the Brain terminal WebSocket. */
export type BrainTerminalMessage =
	| {
			type: 'ready';
			/** Tail of the retained output */
			output: string;
			/** True when older output is not part of `output` */
			truncated: boolean;
			state: BrainTerminalState;
	  }
	| { type: 'data'; data: string }
	| { type: 'state'; state: BrainTerminalState }
	| { type: 'error'; message: string }
	| { type: 'missing' };

/** Live state of one Brain terminal. */
export interface BrainTerminalState {
	status: BrainExecutionStatus;
	controller: BrainController;
	interactive: boolean;
	exitCode?: number;
}

/** Reported work context. This metadata grants no access. */
export interface BrainWorkContext {
	id: string;
	agent: string;
	sessionName?: string;
	goal: string;
}

/** One Brain call or operator decision. Details never contain stdin or output. */
export interface BrainAuditEntry {
	at: string;
	callId?: string;
	work?: BrainWorkContext;
	result?: string;
	tool: string;
	target?: string;
	detail: string;
	outcome: 'ok' | 'denied' | 'error';
	/** Execution or shell that the call used, so the dashboard shows it with that command */
	executionId?: string;
	/** Shell command that the call used */
	commandId?: string;
	/** Goal that Brain gave with an `execute` call */
	goal?: string;
	/** Grant that an extension or a time request concerns, so the group shows it */
	grantId?: string;
}

/** Response of GET /api/brain. */
export interface BrainStatus {
	/** True when the MCP listener runs in this dashboard process */
	enabled: boolean;
	/** Externally reachable MCP URL, from BRAIN_MCP_PUBLIC_URL */
	publicUrl?: string;
	/** Only the private built-in OpenCode listener is running. */
	localOnly?: boolean;
	grants: BrainGrantView[];
	/** Containers that Brain may grant itself access to, newest first */
	autoAccess?: BrainAutoAccessView[];
	executions: BrainExecutionView[];
	audit: BrainAuditEntry[];
}

/** One page of retained execution output. Cursors are absolute character offsets. */
export interface BrainOutputView {
	executionId: string;
	text: string;
	cursor: number;
	nextCursor: number;
	/** True when output before `cursor` was dropped by the retention limit */
	truncatedBefore: boolean;
	/** True when more retained output follows `nextCursor` */
	more: boolean;
	status: BrainExecutionStatus;
	exitCode?: number;
}

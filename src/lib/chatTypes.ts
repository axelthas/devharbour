/** Browser-safe projections of OpenCode v2.4.4 chat responses and events for the Agent app. */
export interface ModelRef {
	id: string;
	providerID: string;
}
export interface ChatModel extends ModelRef {
	name: string;
	/** Provider display name */
	provider?: string;
	/** Context window in tokens */
	context?: number;
}
export type AgentMode = 'build' | 'plan';
/** A running container that a session can work in. */
export interface AgentContainer {
	/** Docker container name */
	name: string;
	/** Display name: the devcontainer or Compose project */
	label: string;
	/** Time left on the grant, or undefined without a grant */
	left?: string;
}
/** One row of the session history. `asks`: open permission requests. */
export interface AgentSession {
	id: string;
	title: string;
	created: number;
	updated: number;
	/** Docker container names the session works in */
	worksIn: string[];
	model?: ModelRef;
	agent: string;
	busy: boolean;
	asks: number;
}
export interface ChatPart {
	type: string;
	text?: string;
	id?: string;
	name?: string;
	state?: {
		status?: string;
		input?: unknown;
		content?: unknown;
		error?: { message?: string };
		metadata?: unknown;
	};
}
export interface ChatMessage {
	id: string;
	type: string;
	text?: string;
	files?: { name?: string }[];
	content?: ChatPart[];
	error?: { message?: string };
	outcome?: string;
	agent?: string;
	model?: ModelRef;
	time?: { created?: number; completed?: number };
}
export interface ChatPermission {
	id: string;
	sessionID: string;
	action: string;
	resources: string[];
	save?: string[];
	message?: string;
	metadata?: Record<string, unknown>;
}
export interface ChatInbox {
	id: string;
	type: string;
	payload?: { text?: string };
}
export interface ChatSnapshot {
	messages: ChatMessage[];
	permissions: ChatPermission[];
	inbox: ChatInbox[];
	info: { id: string; title?: string; model?: ModelRef; agent?: string; worksIn: string[] };
	busy: boolean;
	cursor?: { previous?: string | null; next?: string | null };
}
export interface ChatEvent {
	type: string;
	data?: Record<string, unknown>;
}

/** One DevHarbour MCP call as the transcript shows it. */
export interface AgentStep {
	id: string;
	tool: string;
	command: string;
	goal?: string;
	running: boolean;
	failed: boolean;
	exit?: number;
	output: string;
}

/** The DevHarbour MCP tool name of a part, without the server prefix, or undefined. */
export function devharbourTool(name: string | undefined): string | undefined {
	return /^devharbour[_.]([a-z_]+)$/.exec(name ?? '')?.[1];
}

/** Parse the JSON result text of a DevHarbour MCP call. */
function result(content: unknown): Record<string, unknown> | undefined {
	const text = Array.isArray(content)
		? content
				.map((item) => (item && typeof item === 'object' ? (item as { text?: unknown }).text : ''))
				.filter((t): t is string => typeof t === 'string')
				.join('')
		: typeof content === 'string'
			? content
			: '';
	try {
		const value = JSON.parse(text) as unknown;
		return value && typeof value === 'object'
			? (value as Record<string, unknown>)
			: { output: text };
	} catch {
		return text ? { output: text } : undefined;
	}
}

/** Project one DevHarbour MCP tool part to a transcript step. */
export function stepOf(part: ChatPart): AgentStep {
	const tool = devharbourTool(part.name) ?? part.name ?? 'tool';
	const input = (part.state?.input ?? {}) as Record<string, unknown>;
	const status = part.state?.status ?? 'starting';
	const data = status === 'completed' ? result(part.state?.content) : undefined;
	const exit = typeof data?.exit_code === 'number' ? data.exit_code : undefined;
	const command =
		tool === 'execute' && typeof input.command === 'string'
			? input.command
			: tool === 'write_stdin' && typeof input.text === 'string'
				? `type: ${input.text}`
				: tool.replaceAll('_', ' ');
	return {
		id: part.id ?? `${tool}-${command}`,
		tool,
		command,
		goal: typeof input.goal === 'string' ? input.goal : undefined,
		running: !['completed', 'error'].includes(status) || data?.status === 'running',
		failed: status === 'error' || (exit !== undefined && exit !== 0),
		exit,
		output:
			status === 'error'
				? (part.state?.error?.message ?? 'The call failed.')
				: typeof data?.output === 'string'
					? data.output
					: data
						? JSON.stringify(data, null, 2)
						: ''
	};
}

/** The grant target ID of a DevHarbour MCP part, when it names one. */
export function targetOf(part: ChatPart): string | undefined {
	const input = (part.state?.input ?? {}) as Record<string, unknown>;
	return typeof input.target_id === 'string' ? input.target_id : undefined;
}

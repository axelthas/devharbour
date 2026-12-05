/** Browser-safe projections of OpenCode v2.4.4 chat responses and events for the Agent app. */
export interface ModelRef {
	id: string;
	providerID: string;
}
export interface ChatModel extends ModelRef {
	name: string;
	/** Upstream model ID, when it differs from id */
	modelID?: string;
	/** Provider display name */
	provider?: string;
	/** Context window in tokens */
	context?: number;
}
export type AgentMode = 'build' | 'plan';
/** Access to one tool source in one session. */
export type ToolAccess = 'ask' | 'allow' | 'off';
/** Tool sources of a session: DevHarbour MCP, the OpenWork Gateway and the web. */
export interface AgentTools {
	devharbour: ToolAccess;
	openwork: ToolAccess;
	web: ToolAccess;
}
export const TOOL_DEFAULTS: AgentTools = { devharbour: 'ask', openwork: 'ask', web: 'allow' };
/** Token use as OpenCode reports it per message and per session. */
export interface TokenUsage {
	input?: number;
	output?: number;
	reasoning?: number;
	cache?: { read?: number; write?: number };
}
/** Input, output and reasoning tokens; cache reads are counted separately. */
export function tokenTotal(t?: TokenUsage): number {
	return (t?.input ?? 0) + (t?.output ?? 0) + (t?.reasoning ?? 0);
}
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
	tools: AgentTools;
	cost: number;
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
	cost?: number;
	tokens?: TokenUsage;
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
	info: {
		id: string;
		title?: string;
		model?: ModelRef;
		agent?: string;
		worksIn: string[];
		tools: AgentTools;
		cost?: number;
		tokens?: TokenUsage;
		time?: { created?: number; updated?: number };
	};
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
	/** The tool call itself has not returned yet */
	running: boolean;
	/** The call returned, but the command still runs in the container */
	still: boolean;
	failed: boolean;
	exit?: number;
	output: string;
	/** read_output calls folded into this step */
	reads: number;
	/** An open_shell step: the shell stays open */
	shell: boolean;
	/** Execution or shell ID that later read_output calls name */
	exec?: string;
}

/**
 * Merge the assistant messages of one turn into one: OpenCode writes one message per model step,
 * but the transcript shows one reply with one footer. Cost and tokens add up.
 */
export function mergeTurns(messages: ChatMessage[]): ChatMessage[] {
	const out: ChatMessage[] = [];
	for (const m of messages) {
		const last = out[out.length - 1];
		if (m.type === 'assistant' && last?.type === 'assistant') {
			const a = last.tokens ?? {};
			const b = m.tokens ?? {};
			out[out.length - 1] = {
				...last,
				content: [...(last.content ?? []), ...(m.content ?? [])],
				model: m.model ?? last.model,
				agent: m.agent ?? last.agent,
				error: m.error ?? last.error,
				cost: (last.cost ?? 0) + (m.cost ?? 0),
				tokens: {
					input: (a.input ?? 0) + (b.input ?? 0),
					output: (a.output ?? 0) + (b.output ?? 0),
					reasoning: (a.reasoning ?? 0) + (b.reasoning ?? 0),
					cache: {
						read: (a.cache?.read ?? 0) + (b.cache?.read ?? 0),
						write: (a.cache?.write ?? 0) + (b.cache?.write ?? 0)
					}
				},
				time: { created: last.time?.created, completed: m.time?.completed }
			};
		} else out.push(m);
	}
	return out;
}

/** The newest build counter such as [1913/2050] in command output. */
export function progressOf(output: string): [number, number] | undefined {
	const all = [...output.matchAll(/\[\s*(\d+)\/(\d+)\]/g)];
	const m = all[all.length - 1];
	if (!m) return undefined;
	const [done, total] = [Number(m[1]), Number(m[2])];
	return total > 0 && done <= total ? [done, total] : undefined;
}

/** The artifacts/ path that a write or edit tool part changes, if any. */
export function artifactOf(part: ChatPart): string | undefined {
	if (part.type !== 'tool' || !['write', 'edit', 'patch'].includes(part.name ?? ''))
		return undefined;
	const input = (part.state?.input ?? {}) as Record<string, unknown>;
	for (const value of Object.values(input)) {
		if (typeof value !== 'string') continue;
		const m = /(?:^|\/)(artifacts\/[A-Za-z0-9._\/-]{1,200}\.html?)$/.exec(value);
		if (m) return m[1];
	}
	return undefined;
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
				: tool === 'open_shell'
					? `open shell ${typeof input.name === 'string' ? input.name : ''}`.trim()
					: tool.replaceAll('_', ' ');
	const exec =
		typeof data?.execution_id === 'string'
			? data.execution_id
			: typeof data?.shell_id === 'string'
				? data.shell_id
				: typeof input.shell_id === 'string'
					? input.shell_id
					: undefined;
	return {
		id: part.id ?? `${tool}-${command}`,
		tool,
		command,
		goal: typeof input.goal === 'string' ? input.goal : undefined,
		running: !['completed', 'error'].includes(status),
		still: tool !== 'open_shell' && data?.status === 'running',
		reads: 0,
		shell: tool === 'open_shell' && status !== 'error',
		exec,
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

/** One HTML artifact in the artifacts/ folder of a session. */
export interface ArtifactEntry {
	path: string;
	name: string;
	size: number;
	updated: number;
}

/** Tokens in the context window: input plus cache reads of the newest assistant message. */
export function contextUsed(messages: ChatMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		const t = messages[i].tokens;
		if (messages[i].type === 'assistant' && t && tokenTotal(t) > 0)
			return (t.input ?? 0) + (t.cache?.read ?? 0);
	}
	return 0;
}

/** Format a token count as 980, 8.2k or 1.2M. */
export function compactCount(n: number): string {
	if (n < 1000) return String(Math.round(n));
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

/** Format a USD cost: $0.04, or <$0.01 for small non-zero values. */
export function usd(cost: number | undefined): string {
	if (!cost) return '$0.00';
	return cost < 0.01 ? '<$0.01' : `$${cost.toFixed(2)}`;
}

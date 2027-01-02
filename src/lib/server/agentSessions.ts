/**
 * Agent sessions: OpenCode sessions that the DevHarbour Agent app owns.
 *
 * Every session starts in its own empty scratch folder under the AI volume. It reaches code only
 * through DevHarbour MCP, in the containers that the operator granted. The session permission
 * rules close OpenCode's local shell and file edits; each session chooses its MCP and web tools.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';

/** Parent of every scratch folder. It lives in the persistent AI volume. */
export const AGENT_ROOT = process.env.DASHBOARD_AGENT_ROOT ?? '/dashboard-ai/agent';
/** At most this many containers in Works in. */
export const MAX_WORKS_IN = 16;
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export interface PermissionRule {
	action: string;
	resource: string;
	effect: 'allow' | 'deny' | 'ask';
}

/** The OpenWork Gateway MCP server name. Its tools are openwork-cloud_<tool>. */
export const OPENWORK_MCP = process.env.AI_OPENWORK_MCP || 'openwork-cloud';

/** Access to one tool source in one session. */
export type ToolAccess = 'ask' | 'allow' | 'off';
/** Tool sources a session can open: DevHarbour MCP, the OpenWork Gateway and the web. */
export interface AgentTools {
	devharbour: ToolAccess;
	openwork: ToolAccess;
	web: ToolAccess;
}
/** New sessions ask before container commands and gateway calls, and may use the web. */
export const TOOL_DEFAULTS: AgentTools = { devharbour: 'ask', openwork: 'ask', web: 'allow' };
const ACCESS = ['ask', 'allow', 'off'];

/** Validate a tools object; missing sources take their default. */
export function validTools(value: unknown): AgentTools | undefined {
	if (value === undefined) return { ...TOOL_DEFAULTS };
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const v = value as Record<string, unknown>;
	const out = { ...TOOL_DEFAULTS };
	for (const key of Object.keys(TOOL_DEFAULTS) as (keyof AgentTools)[]) {
		if (v[key] === undefined) continue;
		if (typeof v[key] !== 'string' || !ACCESS.includes(v[key])) return undefined;
		out[key] = v[key] as ToolAccess;
	}
	return out;
}

/**
 * Session rules, applied after the agent rules; the last match wins. A denied tool disappears from
 * the model's tool list, so an Off source is invisible and an Ask source shows a request.
 * Local shell and edits stay closed, except files under the session's artifacts/ folder.
 * `allowed`: actions that the operator allowed for this session.
 */
export function agentRules(tools: AgentTools, allowed: string[] = []): PermissionRule[] {
	const rules: PermissionRule[] = [
		{ action: '*', resource: '*', effect: 'deny' },
		{ action: 'question', resource: '*', effect: 'allow' },
		{ action: 'read', resource: 'artifacts/*', effect: 'allow' },
		{ action: 'glob', resource: 'artifacts/*', effect: 'allow' },
		{ action: 'edit', resource: 'artifacts/*', effect: 'allow' }
	];
	if (tools.devharbour !== 'off') {
		rules.push({ action: 'devharbour_*', resource: '*', effect: 'allow' });
		if (tools.devharbour === 'ask')
			for (const tool of [
				'execute',
				'open_shell',
				'write_stdin',
				'artifact_create',
				'artifact_save',
				'artifact_publish'
			])
				rules.push({ action: `devharbour_${tool}`, resource: '*', effect: 'ask' });
	}
	if (tools.openwork !== 'off')
		rules.push({ action: `${OPENWORK_MCP}_*`, resource: '*', effect: tools.openwork });
	if (tools.web !== 'off')
		for (const action of ['websearch', 'webfetch'])
			rules.push({ action, resource: '*', effect: tools.web });
	const open = (action: string) =>
		(action.startsWith('devharbour_') && tools.devharbour !== 'off') ||
		(action.startsWith(`${OPENWORK_MCP}_`) && tools.openwork !== 'off') ||
		(['websearch', 'webfetch'].includes(action) && tools.web !== 'off');
	for (const action of allowed)
		if (sessionAllowable(action) && open(action))
			rules.push({ action, resource: '*', effect: 'allow' });
	return rules;
}

/** Actions that "Allow for this session" may open: MCP tools and the web, never a local tool. */
export function sessionAllowable(action: unknown): action is string {
	return (
		typeof action === 'string' &&
		(/^devharbour_[a-z_]{1,64}$/.test(action) ||
			(action.startsWith(`${OPENWORK_MCP}_`) && /^[A-Za-z0-9_-]{1,128}$/.test(action)) ||
			action === 'websearch' ||
			action === 'webfetch')
	);
}

/** Validate a Works in list: unique Docker container names, at most MAX_WORKS_IN. */
export function validWorksIn(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || value.length > MAX_WORKS_IN) return undefined;
	if (!value.every((name) => typeof name === 'string')) return undefined;
	// Docker reports names with a leading slash; store the bare name that grants use.
	const names = (value as string[]).map((name) => name.replace(/^\/+/, ''));
	if (!names.every((name) => CONTAINER_NAME.test(name))) return undefined;
	return [...new Set(names)];
}

/** The metadata that marks a session as an Agent session. OpenCode stores it opaquely. */
export function agentMetadata(
	worksIn: string[],
	tools: AgentTools = TOOL_DEFAULTS,
	allowed: string[] = []
) {
	return { devharbour: { agent: true, worksIn, tools, allowed } };
}

/** Externally launched Brimi chats keep the chat-only permission profile. */
export function isExternalBrimiSession(info: unknown): boolean {
	return (
		(info as { metadata?: { devharbour?: { externalBrimi?: unknown } } } | undefined)?.metadata
			?.devharbour?.externalBrimi === true
	);
}

/** Tool access of a session; sessions from before tools existed get the defaults. */
export function toolsOf(info: unknown): AgentTools {
	const value = (info as { metadata?: { devharbour?: { tools?: unknown } } } | undefined)?.metadata
		?.devharbour?.tools;
	return validTools(value) ?? { ...TOOL_DEFAULTS };
}

/** Actions allowed for the rest of a session. */
export function allowedOf(info: unknown): string[] {
	const value = (info as { metadata?: { devharbour?: { allowed?: unknown } } } | undefined)
		?.metadata?.devharbour?.allowed;
	return Array.isArray(value) ? value.filter(sessionAllowable).slice(0, 64) : [];
}

/** Works in of a session, or an empty list when the metadata is missing or malformed. */
export function worksInOf(info: unknown): string[] {
	const value = (info as { metadata?: { devharbour?: { worksIn?: unknown } } } | undefined)
		?.metadata?.devharbour?.worksIn;
	return validWorksIn(value) ?? [];
}

/** True when the session is tagged as an Agent session and its folder is a scratch folder. */
export function isAgentSession(info: unknown, root = AGENT_ROOT): boolean {
	const session = info as
		| { metadata?: { devharbour?: { agent?: unknown } }; location?: { directory?: unknown } }
		| undefined;
	const directory = session?.location?.directory;
	return (
		session?.metadata?.devharbour?.agent === true &&
		typeof directory === 'string' &&
		directory.startsWith(root + sep) &&
		!directory.slice(root.length + 1).includes(sep) &&
		!directory.includes('\0')
	);
}

/** Create one new, empty, private scratch folder and return its canonical path. */
export async function createScratch(root = AGENT_ROOT): Promise<string> {
	await mkdir(root, { recursive: true, mode: 0o700 });
	const folder = join(root, randomUUID());
	await mkdir(folder, { mode: 0o700 });
	return realpath(folder);
}

/** Resolve a session folder again and require it to stay a direct child of the root. */
export async function scratchOf(directory: string, root = AGENT_ROOT): Promise<string> {
	const [canonicalRoot, canonical] = await Promise.all([realpath(root), realpath(directory)]);
	if (
		!canonical.startsWith(canonicalRoot + sep) ||
		canonical.slice(canonicalRoot.length + 1).includes(sep)
	)
		throw new Error('Not an Agent scratch folder.');
	return canonical;
}

/** The context the model reads with each prompt: where it works, what it may use, and how. */
export function contextText(worksIn: string[], tools: AgentTools = TOOL_DEFAULTS): string {
	const where = worksIn.length
		? `Work only in these containers: ${worksIn.join(', ')}. Call devharbour_list_targets to find their target IDs.`
		: 'No container is selected. Do not run container commands.';
	const on = (access: ToolAccess) =>
		access === 'off' ? 'off' : access === 'ask' ? 'on, asks the operator first' : 'on';
	return [
		'This session runs in an empty scratch folder. The local shell and local file edits are off.',
		`DevHarbour MCP (containers): ${on(tools.devharbour)}. OpenWork Gateway MCP (${OPENWORK_MCP}): ${on(tools.openwork)}. Web search and fetch: ${on(tools.web)}.`,
		where,
		'For a long command, call devharbour_execute once and follow it with devharbour_read_output on the same execution_id.',
		'To show a small chart or page in the reply, write one self-contained HTML document in an html code block.',
		'DevHarbour artifacts have two kinds: page (self-contained HTML, no network) and webapp (the fixed DevHarbour SvelteKit template). Use devharbour_artifact_create to create a library item if available. For a session Page you can also save artifacts/<name>/index.html with inline CSS and JavaScript and no network requests.',
		'For a web app, ask the operator to open its draft and grant access to that container. Edit /app only through the granted target. Save with devharbour_artifact_save, then request a publish review with devharbour_artifact_publish. Only the operator can apply the publish or approve service bindings.'
	].join('\n');
}

const CONTEXT_START = '\n\n<devharbour-turn-context>\n';
const CONTEXT_END = '\n</devharbour-turn-context>';

/** Send the latest context in the same text turn. OpenCode labels even inline files as attachments. */
export function agentPrompt(id: string, text: string, context: string) {
	return {
		id,
		text: `${text}${CONTEXT_START}Current DevHarbour instructions, added by the dashboard. Use this text; there is no context file to open. This context replaces earlier DevHarbour context.\n${context}${CONTEXT_END}`,
		metadata: { devharbourContextOffset: text.length }
	};
}

type PromptRecord = Record<string, unknown>;

/** OpenCode preserves metadata in both inbox payloads and delivered user messages. */
function operatorText(value: PromptRecord): PromptRecord {
	const { text, metadata } = value;
	const offset = (metadata as PromptRecord | undefined)?.devharbourContextOffset;
	if (
		typeof text !== 'string' ||
		typeof offset !== 'number' ||
		!Number.isSafeInteger(offset) ||
		offset < 0 ||
		!text.startsWith(CONTEXT_START, offset) ||
		!text.endsWith(CONTEXT_END)
	)
		return value;
	const cleanMetadata = { ...(metadata as PromptRecord) };
	delete cleanMetadata.devharbourContextOffset;
	return { ...value, text: text.slice(0, offset), metadata: cleanMetadata };
}

/** Project a user message or inbox item for the dashboard; leave older turns unchanged. */
export function publicAgentTurn(value: unknown): unknown {
	if (!value || typeof value !== 'object') return value;
	const item = value as PromptRecord;
	if (item.type !== 'user') return item;
	if (item.payload && typeof item.payload === 'object')
		return { ...item, payload: operatorText(item.payload as PromptRecord) };
	return operatorText(item);
}

/** Largest artifact file the chat reads, in bytes. */
export const MAX_ARTIFACT = 2 * 1024 * 1024;
const ARTIFACT_PATH = /^artifacts\/[A-Za-z0-9._-]{1,80}(\/[A-Za-z0-9._-]{1,80}){0,3}\.html?$/;

/** One prototype: an HTML file under the session's artifacts/ folder. */
export interface ArtifactInfo {
	path: string;
	name: string;
	size: number;
	updated: number;
}

/** Reject a missing or redirected artifact root. */
async function artifactRoot(scratch: string): Promise<string> {
	const path = join(scratch, 'artifacts');
	if ((await realpath(path)) !== path) throw new Error('Not an artifact directory.');
	return path;
}

/** List HTML files up to two folders deep under artifacts/, newest first. Symlinks are skipped. */
export async function listArtifacts(scratch: string, limit = 50): Promise<ArtifactInfo[]> {
	const { readdir, lstat } = await import('node:fs/promises');
	if (!(await artifactRoot(scratch).catch(() => undefined))) return [];
	const found: ArtifactInfo[] = [];
	async function walk(relative: string, depth: number) {
		const entries = await readdir(join(scratch, relative), { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			const path = `${relative}/${entry.name}`;
			if (entry.isDirectory() && depth < 2) await walk(path, depth + 1);
			else if (entry.isFile() && ARTIFACT_PATH.test(path)) {
				const stat = await lstat(join(scratch, path)).catch(() => undefined);
				if (!stat?.isFile() || stat.size > MAX_ARTIFACT) continue;
				const parts = path.split('/');
				const name = parts.length > 2 ? parts[parts.length - 2] : parts[1].replace(/\.html?$/, '');
				found.push({ path, name, size: stat.size, updated: stat.mtimeMs });
			}
		}
	}
	await walk('artifacts', 0);
	return found.sort((a, b) => b.updated - a.updated).slice(0, limit);
}

/** Read one artifact as text. The path must stay inside artifacts/ after resolving symlinks. */
export async function readArtifact(scratch: string, path: unknown): Promise<string> {
	const { readFile, lstat } = await import('node:fs/promises');
	if (
		typeof path !== 'string' ||
		!ARTIFACT_PATH.test(path) ||
		path.split('/').some((segment) => segment === '.' || segment === '..')
	)
		throw new Error('Not an artifact path.');
	const base = await artifactRoot(scratch);
	const file = await realpath(join(scratch, path));
	if (!file.startsWith(base + sep)) throw new Error('Not an artifact path.');
	const stat = await lstat(file);
	if (!stat.isFile() || stat.size > MAX_ARTIFACT) throw new Error('The artifact is too large.');
	return readFile(file, 'utf8');
}

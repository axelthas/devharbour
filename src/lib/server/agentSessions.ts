/**
 * Agent sessions: OpenCode sessions that the DevHarbour Agent app owns.
 *
 * Every session starts in its own empty scratch folder under the AI volume. It reaches code only
 * through DevHarbour MCP, in the containers that the operator granted. The session permission
 * rules deny OpenCode's local tools, so the local shell, file edits and web access are closed.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';

/** Parent of every scratch folder. It lives in the persistent AI volume. */
export const AGENT_ROOT = process.env.DASHBOARD_AGENT_ROOT ?? '/dashboard-ai/agent';
/** The context file that every prompt carries. The chat hides it from the transcript. */
export const AGENT_CONTEXT_NAME = 'devharbour-works-in.txt';
/** At most this many containers in Works in. */
export const MAX_WORKS_IN = 16;
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export interface PermissionRule {
	action: string;
	resource: string;
	effect: 'allow' | 'deny' | 'ask';
}

/**
 * Session rules, applied after the agent rules; the last match wins. Deny everything local,
 * allow questions and read-only DevHarbour MCP tools, and ask before a command runs.
 */
export const AGENT_RULES: PermissionRule[] = [
	{ action: '*', resource: '*', effect: 'deny' },
	{ action: 'question', resource: '*', effect: 'allow' },
	{ action: 'devharbour_*', resource: '*', effect: 'allow' },
	{ action: 'devharbour_execute', resource: '*', effect: 'ask' },
	{ action: 'devharbour_open_shell', resource: '*', effect: 'ask' },
	{ action: 'devharbour_write_stdin', resource: '*', effect: 'ask' }
];

/** Actions that "Allow for this session" may open. Never a local tool. */
export function sessionAllowable(action: unknown): action is string {
	return typeof action === 'string' && /^devharbour_[a-z_]{1,64}$/.test(action);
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
export function agentMetadata(worksIn: string[]) {
	return { devharbour: { agent: true, worksIn } };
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

/** The context the model reads with each prompt: where it works and how. */
export function contextText(worksIn: string[]): string {
	const where = worksIn.length
		? `Work only in these containers: ${worksIn.join(', ')}. Call devharbour_list_targets to find their target IDs.`
		: 'No container is selected. Answer as a conversation and do not run commands.';
	return [
		'DevHarbour session context. The operator did not type this text.',
		'This session runs in an empty scratch folder. Local shell, file and web tools are disabled.',
		'Reach code only through the DevHarbour MCP tools, in containers that the operator granted.',
		where
	].join('\n');
}

/** The context as an inline prompt attachment. */
export function contextFile(worksIn: string[]) {
	return {
		uri: `data:text/plain;base64,${Buffer.from(contextText(worksIn)).toString('base64')}`,
		name: AGENT_CONTEXT_NAME
	};
}

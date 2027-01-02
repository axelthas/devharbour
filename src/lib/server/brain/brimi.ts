/** Remote interaction with native Brimi chats created by the same Brain work session. */
import { createHash, randomUUID } from 'node:crypto';
import {
	agentMetadata,
	agentPrompt,
	createScratch,
	isAgentSession,
	isExternalBrimiSession,
	publicAgentTurn,
	type AgentTools
} from '../agentSessions.js';
import { fetchAiChat } from '../aiRuntime.js';
import { screenshotDashboardOrigin } from './screenshotFiles.js';
import type { ToolDefinition } from './tools.js';

const SESSION = /^ses[A-Za-z0-9_-]{1,120}$/;
const REQUEST = /^[A-Za-z0-9_-]{1,64}$/;
const TOOLS: AgentTools = { devharbour: 'off', openwork: 'off', web: 'off' };
const MAX_SESSIONS = 256;
const MAX_PER_WORK = 8;
const LEASE_MS = 4 * 60 * 60 * 1000;
const PROMPT_LIMIT = 24_000;
const session = { type: 'string', minLength: 4, maxLength: 123 };
const request = { type: 'string', minLength: 1, maxLength: 64 };

/** These tools are only advertised on the authenticated external listener. */
export const BRIMI_TOOLS: ToolDefinition[] = [
	{
		name: 'brimi_create',
		title: 'Create a Brimi chat',
		description:
			'Create an idle native Brimi chat and return its dashboard link. No tools or containers are granted. Retry with the same request_id and title if delivery is uncertain.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: { title: { type: 'string', minLength: 1, maxLength: 120 }, request_id: request },
			required: ['title', 'request_id']
		},
		annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false }
	},
	{
		name: 'brimi_send',
		title: 'Send a message to Brimi',
		description:
			'Queue a message in a Brimi chat created under this work_id. Use a new request_id per message; reuse it on retry. Poll brimi_read for the reply.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				session_id: session,
				request_id: request,
				text: { type: 'string', minLength: 1, maxLength: PROMPT_LIMIT }
			},
			required: ['session_id', 'request_id', 'text']
		},
		annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false }
	},
	{
		name: 'brimi_read',
		title: 'Read a Brimi chat',
		description:
			'Read busy state and the latest visible messages in a Brimi chat created under this work_id. Pass the cursor to read older messages. No reasoning, tool payloads or credentials are returned.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				session_id: session,
				cursor: { type: 'string', minLength: 1, maxLength: 1024 }
			},
			required: ['session_id', 'work_id']
		},
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'brimi_stop',
		title: 'Stop work in a Brimi chat',
		description:
			'Interrupt the current Brimi response. This does not delete the chat or its history.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: { session_id: session },
			required: ['session_id']
		},
		annotations: { destructiveHint: false, openWorldHint: false }
	}
];

export class BrimiError extends Error {}

type Fields = Record<string, unknown>;
type Channel = {
	work: string;
	title: string;
	expires: number;
	created: Promise<Fields>;
	turns: Map<string, { digest: string; result: Promise<Fields> }>;
};
const launches = new Map<string, Channel>();
const channels = new Map<string, Channel>();

/** Admit only objects from the known runtime response shape. */
function fields(value: unknown): Fields {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}

/** Validate IDs and size limits on the server, not just in MCP tool schemas. */
function input(args: Fields, key: string, max: number, pattern?: RegExp): string {
	const value = args[key];
	if (
		typeof value !== 'string' ||
		!value.trim() ||
		value.length > max ||
		(pattern && !pattern.test(value))
	)
		throw new BrimiError(`Invalid ${key}.`);
	return value;
}

/** Call the dashboard-owned runtime without forwarding caller headers or paths. */
async function native(path: string, payload?: Fields): Promise<Fields> {
	const signal = AbortSignal.timeout(12_000);
	try {
		const response = await fetchAiChat(
			path,
			payload === undefined
				? { signal }
				: {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(payload),
						signal
					}
		);
		if (!response.ok) {
			await response.body?.cancel();
			throw new BrimiError(
				response.status === 404 ? 'Brimi chat not found.' : 'Brimi could not complete the request.'
			);
		}
		return response.status === 204 ? {} : fields(await response.json());
	} catch (cause) {
		if (cause instanceof BrimiError) throw cause;
		throw new BrimiError('Brimi did not answer. Check AI status in DevHarbour.');
	}
}

/** Create the same kind of private OpenCode session that appears in native Brimi history. */
async function create(channel: Channel): Promise<Fields> {
	const directory = await createScratch();
	const metadata = agentMetadata([], TOOLS);
	const info = fields(
		(
			await native('/api/session', {
				title: channel.title,
				location: { directory },
				metadata: { devharbour: { ...metadata.devharbour, externalBrimi: true } },
				permissions: [{ action: '*', resource: '*', effect: 'deny' }]
			})
		).data
	);
	if (typeof info.id !== 'string' || !SESSION.test(info.id))
		throw new BrimiError('Brimi did not return a chat ID.');
	channels.set(info.id, channel);
	const path = `/apps/devharbour/agent?${new URLSearchParams({ session: info.id })}`;
	return {
		session_id: info.id,
		title: channel.title,
		url: (screenshotDashboardOrigin() ?? '') + path
	};
}

/** Expire remote handles, not chats, and avoid unbounded retry state. */
function prune(now: number) {
	for (const [key, channel] of launches) if (channel.expires <= now) launches.delete(key);
	for (const [id, channel] of channels) if (channel.expires <= now) channels.delete(id);
}

/** Only return user-visible text. Exclude reasoning, tool arguments, metadata and attachments. */
function visibleMessages(data: unknown) {
	if (!Array.isArray(data)) return [];
	return data.slice(0, 10).flatMap((raw) => {
		const item = fields(publicAgentTurn(raw));
		if (item.type !== 'user' && item.type !== 'assistant') return [];
		if (typeof item.id !== 'string') return [];
		const text =
			typeof item.text === 'string'
				? item.text
				: Array.isArray(item.content)
					? item.content
							.map(fields)
							.filter((part) => part.type === 'text' && typeof part.text === 'string')
							.map((part) => part.text)
							.join('\n')
					: '';
		return text
			? [{ id: item.id, role: item.type, text: text.slice(0, 3500), truncated: text.length > 3500 }]
			: [];
	});
}

/** Start, poll, prompt or interrupt a chat without inheriting the external caller's grants. */
export async function runBrimi(name: string, args: Fields, work: string): Promise<Fields> {
	const now = Date.now();
	prune(now);
	if (name === 'brimi_create') {
		const title = input(args, 'title', 120).trim();
		const key = `${work}:${input(args, 'request_id', 64, REQUEST)}`;
		const previous = launches.get(key);
		if (previous) {
			if (title !== previous.title)
				throw new BrimiError('Use a new request_id for a different title.');
			return previous.created;
		}
		if (
			launches.size >= MAX_SESSIONS ||
			[...launches.values()].filter((c) => c.work === work).length >= MAX_PER_WORK
		)
			throw new BrimiError('The limit for remote Brimi chats has been reached.');
		// Register the in-flight result before yielding. Preserve uncertain outcomes to avoid duplicates.
		const channel: Channel = {
			work,
			title,
			expires: now + LEASE_MS,
			turns: new Map(),
			created: Promise.resolve({})
		};
		channel.created = create(channel);
		launches.set(key, channel);
		return channel.created;
	}
	const id = input(args, 'session_id', 123, SESSION);
	const channel = channels.get(id);
	if (!channel || channel.work !== work)
		throw new BrimiError('Brimi chat not found for this work session.');
	const base = `/api/session/${encodeURIComponent(id)}`;
	const info = fields((await native(base)).data);
	if (
		info.id !== id ||
		!isAgentSession(info) ||
		!isExternalBrimiSession(info) ||
		info.archived ||
		fields(info.time).archived
	)
		throw new BrimiError('Brimi chat not found for this work session.');
	if (name === 'brimi_read') {
		const query = new URLSearchParams({ limit: '10', order: 'desc' });
		if (args.cursor !== undefined) query.set('cursor', input(args, 'cursor', 1024));
		const [messages, active, inbox] = await Promise.all([
			native(`${base}/message?${query}`),
			native('/api/session/active'),
			native(`${base}/inbox`)
		]);
		return {
			session_id: id,
			title: typeof info.title === 'string' ? info.title : channel.title,
			busy: Boolean(fields(active.data)[id]),
			queued: Array.isArray(inbox.data) ? inbox.data.length : 0,
			messages: visibleMessages(messages.data),
			cursor: typeof messages.cursor === 'string' ? messages.cursor : null
		};
	}
	if (name === 'brimi_stop') {
		await native(`${base}/interrupt`, {});
		return { session_id: id, interrupt_requested: true };
	}
	if (name !== 'brimi_send') throw new BrimiError('Unknown Brimi action.');
	const key = input(args, 'request_id', 64, REQUEST);
	const text = input(args, 'text', PROMPT_LIMIT);
	const digest = createHash('sha256').update(text).digest('hex');
	const previous = channel.turns.get(key);
	if (previous) {
		if (previous.digest !== digest)
			throw new BrimiError('Use a new request_id for a different message.');
		return previous.result;
	}
	if (channel.turns.size >= 64)
		throw new BrimiError('The message limit for this remote Brimi chat has been reached.');
	const messageId = `msg_${randomUUID()}`;
	const result = native(
		`${base}/prompt`,
		agentPrompt(
			messageId,
			text,
			'This is a chat-only session. Reply in text. No tools or containers are available.'
		)
	).then(() => ({ session_id: id, message_id: messageId, accepted: true }));
	channel.turns.set(key, { digest, result });
	return result;
}

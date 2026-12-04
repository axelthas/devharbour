/**
 * Narrow, authenticated adapter between the Agent app and the OpenCode 2.4.4 API.
 * Agent sessions only: each one runs in its own empty scratch folder with deny-by-default rules.
 * The browser never receives the loopback address, the credential or arbitrary proxy access.
 */
import { error, json } from '@sveltejs/kit';
import { mkdir } from 'node:fs/promises';
import {
	AGENT_ROOT,
	AGENT_RULES,
	agentMetadata,
	contextFile,
	createScratch,
	isAgentSession,
	sessionAllowable,
	validWorksIn,
	worksInOf,
	type PermissionRule
} from '$lib/server/agentSessions';
import { fetchAiChat } from '$lib/server/aiRuntime';
import type { RequestHandler } from './$types';

const SESSION_ID = /^ses[A-Za-z0-9_-]{1,120}$/;
const PERMISSION_ID = /^per[A-Za-z0-9_-]{1,120}$/;
const MESSAGE_ID = /^msg_[A-Za-z0-9_-]{1,120}$/;
const AGENTS = ['build', 'plan'];
const MAX_INPUT = 32_768;
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };
const EVENT_TYPES = [
	'session.created',
	'session.renamed',
	'session.inbox.delivered',
	'session.inbox.enqueued',
	'session.execution.started',
	'session.execution.succeeded',
	'session.execution.failed',
	'session.execution.interrupted',
	'session.text.started',
	'session.text.delta',
	'session.text.ended',
	'session.reasoning.started',
	'session.reasoning.delta',
	'session.reasoning.ended',
	'session.tool.input.started',
	'session.tool.called',
	'session.tool.progress',
	'session.tool.success',
	'session.tool.failed',
	'permission.asked',
	'permission.replied'
];

type ObjectValue = Record<string, unknown>;
type SessionInfo = ObjectValue & {
	id: string;
	title?: string;
	agent?: string;
	model?: { id: string; providerID: string };
	permissions?: PermissionRule[];
	time?: { created?: number; updated?: number };
};

/** Validate a session, permission or message ID before it goes into an upstream path. */
function id(value: unknown, pattern: RegExp): string {
	if (typeof value !== 'string' || !pattern.test(value)) error(400, 'Invalid chat identity.');
	return value;
}

/** Call an explicitly constructed upstream path. Never forward browser credentials or headers. */
async function upstream(path: string, init?: RequestInit): Promise<Response> {
	try {
		return await fetchAiChat(path, init);
	} catch {
		error(503, 'OpenCode is unavailable. Check AI status and container logs.');
	}
}

/** Read an upstream JSON response. Surface the error without leaking server credentials. */
async function read(path: string, init?: RequestInit): Promise<ObjectValue> {
	const response = await upstream(path, init);
	if (!response.ok)
		error(
			response.status >= 400 && response.status < 500 ? response.status : 502,
			'OpenCode could not complete the request.'
		);
	if (response.status === 204) return {};
	return (await response.json()) as ObjectValue;
}

/** A JSON request body for one upstream call. */
function send(payload: unknown = {}, method = 'POST'): RequestInit {
	return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
}

/** Load a session and require it to be an Agent session in a scratch folder. */
async function agentSession(value: unknown): Promise<{ base: string; info: SessionInfo }> {
	const sessionId = id(value, SESSION_ID);
	const base = `/api/session/${encodeURIComponent(sessionId)}`;
	const info = (await read(base)).data as SessionInfo | undefined;
	if (!info || !isAgentSession(info)) error(404, 'Agent session not found.');
	return { base, info };
}

/** The scratch root must exist before OpenCode resolves it as a model location. */
async function root(): Promise<string> {
	await mkdir(AGENT_ROOT, { recursive: true, mode: 0o700 });
	return AGENT_ROOT;
}

/** Only return the model fields the picker needs, never provider headers or bodies. */
async function models() {
	const location = new URLSearchParams({ 'location[directory]': await root() });
	const [list, providers, fallback] = await Promise.all([
		read(`/api/model?${location}`),
		read(`/api/provider?${location}`).catch(() => ({ data: [] })),
		read(`/api/model/default?${location}`).catch(() => ({ data: null }))
	]);
	const names = new Map<string, string>();
	for (const provider of Array.isArray(providers.data) ? providers.data : []) {
		const p = provider as ObjectValue;
		if (typeof p.id === 'string' && typeof p.name === 'string') names.set(p.id, p.name);
	}
	const data = (Array.isArray(list.data) ? list.data : []).flatMap((item: unknown) => {
		const m = (item ?? {}) as ObjectValue;
		if (typeof m.id !== 'string' || typeof m.providerID !== 'string' || typeof m.name !== 'string')
			return [];
		if (m.enabled === false || m.status === 'deprecated') return [];
		const limit = m.limit as { context?: unknown } | undefined;
		return [
			{
				id: m.id,
				providerID: m.providerID,
				name: m.name,
				provider: names.get(m.providerID) ?? m.providerID,
				context: typeof limit?.context === 'number' ? limit.context : undefined
			}
		];
	});
	const d = fallback.data as ObjectValue | null;
	const preferred =
		d && typeof d.id === 'string' && typeof d.providerID === 'string'
			? { id: d.id, providerID: d.providerID }
			: null;
	return { data, default: preferred };
}

/** Every Agent session, newest first, with whether it runs and how many answers it waits for. */
async function sessions() {
	const query = new URLSearchParams({
		parentID: 'null',
		archived: 'false',
		limit: '200',
		order: 'desc'
	});
	const [list, active] = await Promise.all([
		read(`/api/session?${query}`),
		read('/api/session/active')
	]);
	const running = (active.data ?? {}) as ObjectValue;
	const items = (Array.isArray(list.data) ? list.data : []).filter((s) =>
		isAgentSession(s)
	) as SessionInfo[];
	return Promise.all(
		items.map(async (s) => {
			const busy = Boolean(running[s.id]);
			let asks = 0;
			if (busy) {
				const pending = await read(`/api/session/${encodeURIComponent(s.id)}/permission`).catch(
					() => ({ data: [] })
				);
				asks = Array.isArray(pending.data) ? pending.data.length : 0;
			}
			return {
				id: s.id,
				title: typeof s.title === 'string' ? s.title : '',
				created: s.time?.created ?? 0,
				updated: s.time?.updated ?? s.time?.created ?? 0,
				worksIn: worksInOf(s),
				model: s.model,
				agent: s.agent ?? 'build',
				busy,
				asks
			};
		})
	);
}

/** Stream only events of the selected session, discarding other sessions' data. */
function filterEvents(
	body: ReadableStream<Uint8Array>,
	session: string
): ReadableStream<Uint8Array> {
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	let pending = '';
	return body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				pending += decoder.decode(chunk, { stream: true }).replaceAll('\r\n', '\n');
				if (pending.length > 1_000_000) throw new Error('OpenCode event is too large.');
				let end: number;
				while ((end = pending.indexOf('\n\n')) >= 0) {
					const frame = pending.slice(0, end);
					pending = pending.slice(end + 2);
					const data = frame
						.split('\n')
						.filter((line) => line.startsWith('data:'))
						.map((line) => line.slice(5).trimStart())
						.join('\n');
					if (!data) {
						controller.enqueue(encoder.encode(': heartbeat\n\n'));
						continue;
					}
					try {
						const event = JSON.parse(data) as { type?: string; data?: { sessionID?: string } };
						if (event.type === 'server.connected' || event.data?.sessionID === session)
							controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
					} catch {
						/* Ignore malformed upstream events. */
					}
				}
			}
		})
	);
}

/** Read the session list, models, one session's snapshot, or its event stream. */
export const GET: RequestHandler = async ({ url, request }) => {
	const action = url.searchParams.get('action');
	if (action === 'info') {
		const info = await read('/api/info');
		return json({ version: typeof info.version === 'string' ? info.version : '' }, NO_STORE);
	}
	if (action === 'sessions') return json({ data: await sessions() }, NO_STORE);
	if (action === 'models') return json(await models(), NO_STORE);
	const { base, info } = await agentSession(url.searchParams.get('session'));
	if (action === 'snapshot') {
		const [messages, permission, active, inbox] = await Promise.all([
			read(`${base}/message?order=desc&limit=100`),
			read(`${base}/permission`),
			read('/api/session/active'),
			read(`${base}/inbox`)
		]);
		return json(
			{
				messages: messages.data,
				cursor: messages.cursor,
				permissions: permission.data,
				info: {
					id: info.id,
					title: info.title,
					model: info.model,
					agent: info.agent,
					worksIn: worksInOf(info)
				},
				busy: Boolean((active.data as ObjectValue | undefined)?.[info.id]),
				inbox: inbox.data
			},
			NO_STORE
		);
	}
	if (action === 'events') {
		const query = new URLSearchParams();
		for (const type of EVENT_TYPES) query.append('types', type);
		const response = await upstream(`/api/event?${query}`, { signal: request.signal });
		if (!response.ok || !response.body) error(502, 'OpenCode event stream is unavailable.');
		return new Response(filterEvents(response.body, info.id), {
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache, no-transform',
				'X-Accel-Buffering': 'no'
			}
		});
	}
	error(400, 'Invalid chat action.');
};

/** Validate a model reference from the browser. */
function modelRef(value: unknown): { id: string; providerID: string } {
	const model = value as ObjectValue | undefined;
	if (
		!model ||
		typeof model.id !== 'string' ||
		typeof model.providerID !== 'string' ||
		!model.id ||
		!model.providerID ||
		model.id.length > 256 ||
		model.providerID.length > 256
	)
		error(400, 'Select a model.');
	return { id: model.id, providerID: model.providerID };
}

/** Create, prompt, interrupt, rename, archive or configure an Agent session, or answer it. */
export const POST: RequestHandler = async ({ request }) => {
	const text = await request.text();
	if (text.length > MAX_INPUT) error(413, 'Chat request is too large.');
	let body: ObjectValue;
	try {
		body = JSON.parse(text) as ObjectValue;
	} catch {
		error(400, 'Invalid chat request.');
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) error(400, 'Invalid chat request.');
	if (body.action === 'create') {
		const worksIn = validWorksIn(body.worksIn ?? []);
		if (!worksIn) error(400, 'Choose up to 16 containers by name.');
		if (body.agent !== undefined && !AGENTS.includes(String(body.agent)))
			error(400, 'Choose Build or Plan.');
		const directory = await createScratch();
		return json(
			await read(
				'/api/session',
				send({
					location: { directory },
					metadata: agentMetadata(worksIn),
					permissions: AGENT_RULES,
					...(body.agent ? { agent: body.agent } : {}),
					...(body.model ? { model: modelRef(body.model) } : {})
				})
			)
		);
	}
	const { base, info } = await agentSession(body.session);
	if (body.action === 'prompt') {
		if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > MAX_INPUT - 2000)
			error(400, 'Enter a message.');
		const messageId = id(body.id, MESSAGE_ID);
		return json(
			await read(
				`${base}/prompt`,
				send({ id: messageId, text: body.text, files: [contextFile(worksInOf(info))] })
			)
		);
	}
	if (body.action === 'interrupt') return json(await read(`${base}/interrupt`, send()));
	if (body.action === 'model')
		return json(await read(`${base}/model`, send({ model: modelRef(body.model) })));
	if (body.action === 'agent') {
		if (!AGENTS.includes(String(body.agent))) error(400, 'Choose Build or Plan.');
		return json(await read(`${base}/agent`, send({ agent: body.agent })));
	}
	if (body.action === 'rename') {
		if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200)
			error(400, 'Enter a title of at most 200 characters.');
		return json(await read(base, send({ title: body.title.trim() }, 'PATCH')));
	}
	if (body.action === 'archive') {
		if (typeof body.archived !== 'boolean') error(400, 'Invalid archive request.');
		return json(await read(base, send({ archived: body.archived }, 'PATCH')));
	}
	if (body.action === 'worksIn') {
		const worksIn = validWorksIn(body.worksIn);
		if (!worksIn) error(400, 'Choose up to 16 containers by name.');
		return json(await read(base, send({ metadata: agentMetadata(worksIn) }, 'PATCH')));
	}
	if (body.action === 'permission') {
		const requestId = id(body.permission, PERMISSION_ID);
		const decision = String(body.decision);
		if (!['once', 'session', 'reject'].includes(decision)) error(400, 'Invalid permission reply.');
		if (decision === 'session') {
			// OpenCode saves "always" for the whole project. Allow this action in this session only.
			const pending = await read(`${base}/permission`);
			const asked = (Array.isArray(pending.data) ? pending.data : []).find(
				(item) => (item as ObjectValue).id === requestId
			) as ObjectValue | undefined;
			if (!asked) error(404, 'The request is no longer open.');
			if (!sessionAllowable(asked.action)) error(400, 'This request can only be allowed once.');
			const rules = [
				...(info.permissions ?? AGENT_RULES),
				{ action: asked.action, resource: '*', effect: 'allow' }
			];
			await read(base, send({ permissions: rules }, 'PATCH'));
		}
		return json(
			await read(
				`${base}/permission/${encodeURIComponent(requestId)}/reply`,
				send({ decision: decision === 'session' ? 'once' : decision })
			)
		);
	}
	error(400, 'Invalid chat action.');
};

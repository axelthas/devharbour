/** Narrow, authenticated adapter for the OpenCode 2.4.4 native chat API.
 * The browser never receives the loopback address, credential, or arbitrary proxy access.
 */
import { error, json } from '@sveltejs/kit';
import { aiDirectory, aiFolders } from '$lib/server/aiPaths';
import { fetchAiChat } from '$lib/server/aiRuntime';
import type { RequestHandler } from './$types';

const SESSION_ID = /^ses[A-Za-z0-9_-]{1,120}$/;
const PERMISSION_ID = /^per[A-Za-z0-9_-]{1,120}$/;
const MAX_INPUT = 32_768;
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

/** Validate the requested location against the mounted workspace, including symlinks. */
async function directory(value: unknown): Promise<string> {
	if (typeof value !== 'string' || value.length > 4096 || value.includes('\0'))
		error(400, 'A workspace directory is required.');
	try {
		return await aiDirectory(process.env.WORKSPACE_ROOT ?? '/workspaces', value);
	} catch {
		error(400, 'Select an existing directory inside the workspace.');
	}
}

/** Validate a session or permission ID before putting it into an upstream path. */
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

/** Require the session to belong to the requested, canonical workspace directory. */
async function sessionPath(session: unknown, path: string): Promise<string> {
	const sessionId = id(session, SESSION_ID);
	const base = `/api/session/${encodeURIComponent(sessionId)}`;
	const result = await read(base);
	const info = result.data as { location?: { directory?: string } } | undefined;
	if (info?.location?.directory !== path) error(404, 'Session not found in this workspace.');
	return base;
}

/** Only return model fields needed by the UI, never upstream provider headers or bodies. */
function models(result: ObjectValue) {
	const items = Array.isArray(result.data) ? result.data : [];
	return items.flatMap((item: unknown) => {
		if (!item || typeof item !== 'object') return [];
		const m = item as Record<string, unknown>;
		if (
			typeof m.id !== 'string' ||
			typeof m.providerID !== 'string' ||
			typeof m.name !== 'string' ||
			m.enabled !== true
		)
			return [];
		return [{ id: m.id, providerID: m.providerID, name: m.name }];
	});
}

/** Stream only events belonging to the selected session, discarding unrelated session data. */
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

/** Read sessions, messages, model choices, permissions, or the selected session's event stream. */
export const GET: RequestHandler = async ({ url, request }) => {
	const path = await directory(url.searchParams.get('path'));
	const action = url.searchParams.get('action');
	if (action === 'folders') {
		return json(await aiFolders(process.env.WORKSPACE_ROOT ?? '/workspaces', path), {
			headers: { 'Cache-Control': 'no-store' }
		});
	}
	if (action === 'info') {
		const info = await read('/api/info');
		return json(
			{ version: typeof info.version === 'string' ? info.version : '' },
			{
				headers: { 'Cache-Control': 'no-store' }
			}
		);
	}
	if (action === 'sessions') {
		const query = new URLSearchParams({
			directory: path,
			parentID: 'null',
			archived: 'false',
			limit: '100',
			order: 'desc'
		});
		return json(await read(`/api/session?${query}`), { headers: { 'Cache-Control': 'no-store' } });
	}
	if (action === 'models') {
		const query = new URLSearchParams({ 'location[directory]': path });
		return json(
			{ data: models(await read(`/api/model?${query}`)) },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}
	const session = id(url.searchParams.get('session'), SESSION_ID);
	const base = await sessionPath(session, path);
	if (action === 'snapshot') {
		const [messages, permission, info, active, inbox] = await Promise.all([
			read(`${base}/message?order=desc&limit=100`),
			read(`${base}/permission`),
			read(base),
			read('/api/session/active'),
			read(`${base}/inbox`)
		]);
		return json(
			{
				messages: messages.data,
				cursor: messages.cursor,
				permissions: permission.data,
				info: info.data,
				busy: Boolean((active.data as ObjectValue | undefined)?.[session]),
				inbox: inbox.data
			},
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}
	if (action === 'events') {
		const query = new URLSearchParams();
		for (const type of EVENT_TYPES) query.append('types', type);
		const response = await upstream(`/api/event?${query}`, { signal: request.signal });
		if (!response.ok || !response.body) error(502, 'OpenCode event stream is unavailable.');
		return new Response(filterEvents(response.body, session), {
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache, no-transform',
				'X-Accel-Buffering': 'no'
			}
		});
	}
	error(400, 'Invalid chat action.');
};

/** Create a session, send a prompt, interrupt it, switch its model, or answer a permission. */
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
	const path = await directory(body.path);
	const options = (payload?: unknown): RequestInit => ({
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload ?? {})
	});
	if (body.action === 'create')
		return json(await read('/api/session', options({ location: { directory: path } })));
	const base = await sessionPath(body.session, path);
	if (body.action === 'prompt') {
		if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > MAX_INPUT - 500)
			error(400, 'Enter a message.');
		const messageId = id(body.id, /^msg_[A-Za-z0-9_-]{1,120}$/);
		return json(await read(`${base}/prompt`, options({ id: messageId, text: body.text })));
	}
	if (body.action === 'interrupt') return json(await read(`${base}/interrupt`, options()));
	if (body.action === 'model') {
		const model = body.model as ObjectValue | undefined;
		if (
			!model ||
			typeof model.id !== 'string' ||
			typeof model.providerID !== 'string' ||
			model.id.length > 256 ||
			model.providerID.length > 256
		)
			error(400, 'Select a model.');
		return json(
			await read(
				`${base}/model`,
				options({ model: { id: model.id, providerID: model.providerID } })
			)
		);
	}
	if (body.action === 'permission') {
		const requestId = id(body.permission, PERMISSION_ID);
		if (!['once', 'always', 'reject'].includes(String(body.decision)))
			error(400, 'Invalid permission reply.');
		return json(
			await read(
				`${base}/permission/${encodeURIComponent(requestId)}/reply`,
				options({ decision: body.decision })
			)
		);
	}
	error(400, 'Invalid chat action.');
};

/**
 * Narrow, authenticated adapter between the Agent app and the OpenCode 2.4.4 API.
 * Agent sessions only: each one runs in its own empty scratch folder with deny-by-default rules.
 * The browser never receives the loopback address, the credential or arbitrary proxy access.
 */
import { error, json } from '@sveltejs/kit';
import { mkdir } from 'node:fs/promises';
import { basename } from 'node:path';
import {
	artifactEditorOf,
	issueArtifactTurn,
	endArtifactTurns,
	type ArtifactEditor
} from '$lib/server/artifacts/editorSession';
import { findWebApp } from '$lib/server/artifacts/webapps';
import { openDraftAccess } from '$lib/server/artifacts/agentTools';
import { stopExecution } from '$lib/server/brain/executions';
import { pageLibrary } from '$lib/server/artifacts/pages';
import { artifactEditable } from '$lib/server/artifacts/ownership';
import {
	AGENT_ROOT,
	agentPrompt,
	agentMetadata,
	agentRules,
	allowedOf,
	toolsOf,
	validTools,
	contextText,
	publicAgentTurn,
	createScratch,
	isAgentSession,
	isExternalBrimiSession,
	listArtifacts,
	readArtifact,
	scratchOf,
	sessionAllowable,
	validWorksIn,
	worksInOf,
	type PermissionRule
} from '$lib/server/agentSessions';
import { defaultModelRef } from '$lib/server/aiConfig';
import { fetchAiChat } from '$lib/server/aiRuntime';
import type { RequestHandler } from './$types';

const ARTIFACT_ID = /^[a-f0-9]{64}$/;
const EDITOR_TOOLS = { devharbour: 'allow', web: 'off', openwork: 'off' } as const;
const EDITOR_RULES: PermissionRule[] = [
	{ action: '*', resource: '*', effect: 'deny' },
	{ action: 'question', resource: '*', effect: 'allow' },
	{ action: 'devharbour_artifact_work', resource: '*', effect: 'allow' }
];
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
				modelID: typeof m.modelID === 'string' ? m.modelID : m.id,
				provider: names.get(m.providerID) ?? m.providerID,
				context: typeof limit?.context === 'number' ? limit.context : undefined
			}
		];
	});
	// Tern policy: when OpenWork supplies models, offer only those. AI_OPENWORK_ONLY=0 lists all.
	const openwork = data.filter((m) => m.providerID.startsWith(OPENWORK_PROVIDER_PREFIX));
	const onlyOpenwork = openwork.length > 0 && process.env.AI_OPENWORK_ONLY !== '0';
	const offered = onlyOpenwork ? openwork : data;
	const d = fallback.data as ObjectValue | null;
	const configured = defaultModelRef();
	const match = (ref?: { id: string; providerID: string } | null) =>
		ref
			? offered.find(
					(m) => m.providerID === ref.providerID && (m.id === ref.id || m.modelID === ref.id)
				)
			: undefined;
	const chosen = match(configured);
	if (chosen)
		return {
			data: offered,
			default: { id: chosen.id, providerID: chosen.providerID },
			policy: onlyOpenwork ? 'openwork' : 'all'
		};
	let preferred =
		d && typeof d.id === 'string' && typeof d.providerID === 'string'
			? { id: d.id, providerID: d.providerID }
			: null;
	if (!offered.some((m) => m.id === preferred?.id && m.providerID === preferred?.providerID))
		preferred = offered[0] ? { id: offered[0].id, providerID: offered[0].providerID } : null;
	return { data: offered, default: preferred, policy: onlyOpenwork ? 'openwork' : 'all' };
}

/** OpenWork AI Gateway providers are named ipr_…; the plugin registers the openwork integration. */
const OPENWORK_PROVIDER_PREFIX = 'ipr_';
const OPENWORK = '/api/integration/openwork';
const ATTEMPT_ID = /^con_[A-Za-z0-9]{1,120}$/;

/** Whether the OpenWork plugin is loaded and signed in. The plugin loads shortly after start. */
async function openworkStatus() {
	const location = new URLSearchParams({ 'location[directory]': await root() });
	const response = await upstream(`${OPENWORK}?${location}`);
	if (response.status === 404) return { available: false, connected: false };
	if (!response.ok) error(502, 'OpenCode did not report the OpenWork integration.');
	const body = (await response.json()) as { data?: { connections?: unknown[] } };
	return { available: true, connected: (body.data?.connections?.length ?? 0) > 0 };
}

/** Start a device-code sign-in. The user confirms the code on any device; OpenCode polls. */
async function openworkLogin() {
	const location = new URLSearchParams({ 'location[directory]': await root() });
	const body = await read(`${OPENWORK}/connect/oauth?${location}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ methodID: 'code' })
	});
	const attempt = body.data as ObjectValue;
	if (
		typeof attempt?.attemptID !== 'string' ||
		!ATTEMPT_ID.test(attempt.attemptID) ||
		typeof attempt.url !== 'string' ||
		!attempt.url.startsWith('https://')
	)
		error(502, 'OpenWork returned an unexpected sign-in.');
	const time = attempt.time as { expires?: unknown } | undefined;
	return {
		attempt: attempt.attemptID,
		url: attempt.url,
		instructions: typeof attempt.instructions === 'string' ? attempt.instructions : '',
		expires: typeof time?.expires === 'number' ? time.expires : undefined
	};
}

/** Read a sign-in attempt. On completion, reload OpenCode so the OpenWork models load. */
async function openworkAttempt(value: unknown) {
	const attempt = id(value, ATTEMPT_ID);
	const location = new URLSearchParams({ 'location[directory]': await root() });
	const body = await read(`${OPENWORK}/connect/oauth/${attempt}?${location}`);
	const state = body.data as { status?: unknown; message?: unknown } | undefined;
	const status = typeof state?.status === 'string' ? state.status : 'failed';
	if (status === 'complete')
		await read('/api/location/reload', { method: 'POST' }).catch(() => undefined);
	return { status, message: typeof state?.message === 'string' ? state.message : undefined };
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
				tools: toolsOf(s),
				cost: typeof s.cost === 'number' ? s.cost : 0,
				model: s.model,
				agent: s.agent ?? 'build',
				busy,
				asks
			};
		})
	);
}

/** Resolve only editable projects. Installs from projects the operator does not own must be forked. */
async function verifyEditor(value: unknown): Promise<ArtifactEditor> {
	const editor = value as Partial<ArtifactEditor> | undefined;
	const artifact = id(editor?.id, ARTIFACT_ID);
	if (editor?.kind === 'page') {
		const entry = (await pageLibrary.list()).find((item) => item.id === artifact);
		if (!entry) error(404, 'Page not found.');
		if (!(await artifactEditable(entry, 'page'))) error(403, 'Fork this Page before editing.');
		return { id: artifact, kind: 'page' };
	}
	if (editor?.kind === 'webapp') {
		const app = await findWebApp(artifact);
		if (!app) error(404, 'Web app not found.');
		if (!(await artifactEditable(app, 'webapp'))) error(403, 'Fork this web app before editing.');
		const branch =
			typeof editor.branch === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(editor.branch)
				? editor.branch
				: undefined;
		return { id: artifact, kind: 'webapp', ...(branch ? { branch } : {}) };
	}
	error(400, 'Choose an artifact type.');
}

/** Restore the latest conversation for this artifact without selecting an unrelated session. */
async function editorSession(editor: ArtifactEditor) {
	const list = await read('/api/session?parentID=null&archived=false&limit=200&order=desc');
	return (Array.isArray(list.data) ? list.data : []).find((item) => {
		const target = artifactEditorOf(item);
		return (
			isAgentSession(item) &&
			target?.id === editor.id &&
			target.kind === editor.kind &&
			target.branch === editor.branch
		);
	}) as SessionInfo | undefined;
}

/** Supply task-scoped editing context without granting local files or commit/publish tools. */
function editorContext(editor: ArtifactEditor, turn: string) {
	const action =
		editor.kind === 'page'
			? 'Read the Page with read_page. Use stage_page to stage the complete self-contained replacement HTML. No network dependencies.'
			: 'Use execute to edit and check the assigned working copy in /app. Use output with that call’s execution_id to check results.';
	return `Edit only the assigned DevHarbour artifact with devharbour_artifact_work. Use turn ${turn} on each call. ${action} Do not commit, tag or publish. First call report with your overall goal for the requested change. Leave the result for review.`;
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
						const event = JSON.parse(data) as {
							type?: string;
							data?: { sessionID?: string; item?: unknown };
						};
						if (event.type === 'session.inbox.enqueued' && event.data)
							event.data.item = publicAgentTurn(event.data.item);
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
	if (action === 'artifactSession') {
		const editor = await verifyEditor({
			id: url.searchParams.get('artifact'),
			kind: url.searchParams.get('kind'),
			branch: url.searchParams.get('branch') ?? undefined
		});
		return json({ session: (await editorSession(editor))?.id ?? null }, NO_STORE);
	}
	if (action === 'sessions') return json({ data: await sessions() }, NO_STORE);
	if (action === 'models') return json(await models(), NO_STORE);
	if (action === 'openwork') return json(await openworkStatus(), NO_STORE);
	if (action === 'openworkAttempt')
		return json(await openworkAttempt(url.searchParams.get('attempt')), NO_STORE);
	const { base, info } = await agentSession(url.searchParams.get('session'));
	if (action === 'artifacts' || action === 'artifact') {
		const directory = (info.location as { directory?: string } | undefined)?.directory ?? '';
		const scratch = await scratchOf(directory).catch(() => error(404, 'Session folder not found.'));
		if (action === 'artifacts') {
			const data = await listArtifacts(scratch);
			if (data.length)
				await pageLibrary.capture(basename(scratch), info.id).catch((cause) => {
					console.error('[artifacts] Could not save Agent Pages', (cause as Error).name);
				});
			return json({ data }, NO_STORE);
		}
		const html = await readArtifact(scratch, url.searchParams.get('path')).catch(() =>
			error(404, 'Artifact not found.')
		);
		return json({ html }, NO_STORE);
	}
	if (action === 'snapshot') {
		const [messages, permission, active, inbox] = await Promise.all([
			read(`${base}/message?order=desc&limit=100`),
			read(`${base}/permission`),
			read('/api/session/active'),
			read(`${base}/inbox`)
		]);
		return json(
			{
				messages: Array.isArray(messages.data) ? messages.data.map(publicAgentTurn) : messages.data,
				cursor: messages.cursor,
				permissions: permission.data,
				info: {
					id: info.id,
					title: info.title,
					model: info.model,
					agent: info.agent,
					worksIn: worksInOf(info),
					tools: toolsOf(info),
					cost: info.cost,
					tokens: info.tokens,
					time: info.time
				},
				busy: Boolean((active.data as ObjectValue | undefined)?.[info.id]),
				inbox: Array.isArray(inbox.data) ? inbox.data.map(publicAgentTurn) : inbox.data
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
	if (body.action === 'openworkLogin') return json(await openworkLogin());
	if (body.action === 'openworkCancel') {
		const attempt = id(body.attempt, ATTEMPT_ID);
		const location = new URLSearchParams({ 'location[directory]': await root() });
		await read(`${OPENWORK}/connect/oauth/${attempt}?${location}`, { method: 'DELETE' }).catch(
			() => undefined
		);
		return json({ ok: true });
	}
	if (body.action === 'create') {
		const editor =
			body.artifactEditor === undefined ? undefined : await verifyEditor(body.artifactEditor);
		const existing = editor && (await editorSession(editor));
		if (existing) return json({ data: { id: existing.id } });
		const worksIn = validWorksIn(body.worksIn ?? []);
		if (!worksIn) error(400, 'Choose up to 16 containers by name.');
		if (body.agent !== undefined && !AGENTS.includes(String(body.agent)))
			error(400, 'Choose Build or Plan.');
		const tools = validTools(body.tools);
		if (!tools) error(400, 'Choose ask, allow or off for each tool source.');
		const directory = await createScratch();
		return json(
			await read(
				'/api/session',
				send({
					location: { directory },
					metadata: editor
						? {
								devharbour: {
									...agentMetadata([], EDITOR_TOOLS).devharbour,
									artifactEditor: editor
								}
							}
						: agentMetadata(worksIn, tools),
					permissions: editor ? EDITOR_RULES : agentRules(tools),
					...(body.agent ? { agent: body.agent } : {}),
					...(body.model ? { model: modelRef(body.model) } : {})
				})
			)
		);
	}
	const { base, info } = await agentSession(body.session);
	const editor = artifactEditorOf(info);
	if (
		isExternalBrimiSession(info) &&
		['tools', 'worksIn', 'permission', 'agent'].includes(String(body.action))
	)
		error(403, 'External Brimi chats are chat-only. Start a separate chat to enable tools.');
	if (editor && ['tools', 'worksIn', 'permission', 'agent'].includes(String(body.action)))
		error(403, 'Artifact editing access is fixed to this artifact.');
	if (body.action === 'prompt') {
		if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > MAX_INPUT - 2000)
			error(400, 'Enter a message.');
		const messageId = id(body.id, MESSAGE_ID);
		let context = contextText(worksInOf(info), toolsOf(info));
		if (editor) {
			await verifyEditor(editor);
			const grant =
				editor.kind === 'webapp'
					? (
							await openDraftAccess(
								editor.id,
								body.text.trim().slice(0, 200),
								true,
								undefined,
								editor.branch
							).catch((cause: unknown) =>
								error(
									409,
									cause instanceof Error && cause.constructor === Error
										? cause.message
										: 'Could not open the working copy.'
								)
							)
						).target_id
					: undefined;
			context = editorContext(editor, issueArtifactTurn(info.id, editor, grant));
		}
		const result = await read(`${base}/prompt`, send(agentPrompt(messageId, body.text, context)));
		return json({ ...result, data: publicAgentTurn(result.data) });
	}
	if (body.action === 'interrupt') {
		if (editor)
			await Promise.allSettled(
				endArtifactTurns(info.id).map((execution) =>
					stopExecution(execution, 'Stopped in the artifact editor')
				)
			);
		return json(await read(`${base}/interrupt`, send()));
	}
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
		return json(
			await read(
				base,
				send({ metadata: agentMetadata(worksIn, toolsOf(info), allowedOf(info)) }, 'PATCH')
			)
		);
	}
	if (body.action === 'tools') {
		const tools = validTools(body.tools);
		if (!tools || body.tools === undefined)
			error(400, 'Choose ask, allow or off for each tool source.');
		// Rebuild the rules: an Off source drops its session allows too, until it is on again.
		const allowed = allowedOf(info);
		return json(
			await read(
				base,
				send(
					{
						metadata: agentMetadata(worksInOf(info), tools, allowed),
						permissions: agentRules(tools, allowed)
					},
					'PATCH'
				)
			)
		);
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
			const tools = toolsOf(info);
			const allowed = [...new Set([...allowedOf(info), asked.action])];
			await read(
				base,
				send(
					{
						metadata: agentMetadata(worksInOf(info), tools, allowed),
						permissions: agentRules(tools, allowed)
					},
					'PATCH'
				)
			);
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

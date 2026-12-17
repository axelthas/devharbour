import { fetchAiChat } from '../aiRuntime.js';
import { isAgentSession } from '../agentSessions.js';
import { BrainAccessError, liveGrant } from '../brain/access.js';
import { handleMcpMessage } from '../brain/mcp.js';
import { callTool, type ToolDefinition, type ToolResult } from '../brain/tools.js';
import { pageLibrary } from './pages.js';
import {
	appSummary,
	createWebApp,
	findWebApp,
	listWebApps,
	reviewWebAppDraft,
	saveWebAppDraft
} from './webapps.js';

const ID = /^[a-f0-9]{64}$/;
const SESSION = /^ses[A-Za-z0-9_-]{1,120}$/;
const MAX_PAGE_TOOL = 48_000;
const clientId = { type: 'string', minLength: 64, maxLength: 64 };
const grantId = { type: 'string', minLength: 1, maxLength: 64 };

/** Tools for authenticated DevHarbour MCP clients; no tool can grant itself service or shell access. */
const artifactTools: ToolDefinition[] = [
	{
		name: 'artifact_create',
		title: 'Create an artifact',
		description:
			'Create a central Page or an editable web app from the fixed template. Web apps start stopped and have no binding or shell access.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['kind', 'name'],
			properties: {
				kind: { type: 'string', enum: ['page', 'webapp'] },
				name: { type: 'string', minLength: 1, maxLength: 80 },
				html: {
					type: 'string',
					maxLength: MAX_PAGE_TOOL,
					description: 'Self-contained HTML for a Page only.'
				},
				session: {
					type: 'string',
					maxLength: 123,
					description: 'Optional known Agent session ID for a Page link.'
				}
			}
		}
	},
	{
		name: 'artifact_list',
		title: 'List artifacts',
		description: 'List saved artifacts in the central library.',
		inputSchema: { type: 'object', additionalProperties: false },
		annotations: { readOnlyHint: true }
	},
	{
		name: 'artifact_status',
		title: 'Read artifact status',
		description: 'Read the safe library status of an artifact without accessing its services.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id'],
			properties: { id: clientId }
		},
		annotations: { readOnlyHint: true }
	},
	{
		name: 'artifact_save',
		title: 'Save a web app draft',
		description:
			'Save a Git snapshot from the app draft. Requires the matching reviewed DevHarbour target_id from list_targets.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id', 'target_id'],
			properties: { id: clientId, target_id: grantId }
		}
	},
	{
		name: 'artifact_publish',
		title: 'Request a publish review',
		description:
			'Prepare a publish review of the saved draft. Only the operator can apply it. Requires the matching draft target_id from list_targets.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id', 'target_id'],
			properties: { id: clientId, target_id: grantId }
		}
	}
];

/** Refuse undeclared or nonobject parameters independently of the client schema. */
function argumentsOf(name: string, raw: unknown) {
	const allowed =
		name === 'artifact_create'
			? ['kind', 'name', 'html', 'session']
			: name === 'artifact_list'
				? []
				: name === 'artifact_status'
					? ['id']
					: ['id', 'target_id'];
	const value = raw ?? {};
	if (
		!value ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		Object.keys(value).some((key) => !allowed.includes(key))
	)
		throw new Error('Invalid artifact tool arguments.');
	return value as Record<string, unknown>;
}

/** Link a Page only to a verified Agent session. */
async function verifySession(value: unknown) {
	if (value === undefined) return;
	if (typeof value !== 'string' || !SESSION.test(value)) throw new Error('Invalid Agent session.');
	const response = await fetchAiChat(`/api/session/${encodeURIComponent(value)}`);
	if (!response.ok || !isAgentSession((await response.json()).data))
		throw new Error('Agent session not found.');
	return value;
}

/** Handle just the artifact tools without granting container access or applying a publish. */
async function artifactCall(name: string, input: unknown): Promise<Record<string, unknown>> {
	const args = argumentsOf(name, input);
	if (name === 'artifact_create') {
		const { kind, name: label, html, session } = args;
		if (typeof label !== 'string' || !label.trim() || label.length > 80)
			throw new Error('Provide an artifact name of 1 to 80 characters.');
		if (kind === 'page') {
			if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_PAGE_TOOL)
				throw new Error('Provide a self-contained HTML Page of at most 48,000 bytes.');
			const created = await pageLibrary.create(label, html, await verifySession(session));
			return { ...created, path: `/apps/devharbour/artifacts?page=${created.id}` };
		}
		if (kind !== 'webapp' || html !== undefined || session !== undefined)
			throw new Error('Choose page or webapp. Only a Page accepts HTML or a session link.');
		const app = await createWebApp(label);
		return {
			...appSummary(app),
			kind,
			path: `/apps/devharbour/artifacts?app=${app.id}&draft=1`,
			next: 'Ask the operator to start the draft and review Agent access.'
		};
	}
	if (name === 'artifact_list') {
		const [pages, apps] = await Promise.all([pageLibrary.list(), listWebApps()]);
		return {
			pages: pages.slice(0, 50),
			apps: apps
				.slice(0, 50)
				.map(({ id, name, commit, started }) => ({ id, name, commit, started }))
		};
	}
	const { id, target_id: target } = args;
	if (typeof id !== 'string' || !ID.test(id)) throw new Error('Provide the exact artifact ID.');
	const app = await findWebApp(id);
	if (name === 'artifact_status') {
		if (app) return { ...appSummary(app), kind: 'webapp' };
		const item = (await pageLibrary.list()).find((page) => page.id === id);
		if (item) return { ...item };
		throw new Error('Artifact not found.');
	}
	if (typeof target !== 'string' || !target || target.length > 64)
		throw new Error('Provide the draft target_id from list_targets.');
	const requireAccess = async (containerId: string) => {
		const grant = await liveGrant(target);
		if (grant.containerId !== containerId)
			throw new Error('The target is not the reviewed draft for this app.');
	};
	if (name === 'artifact_save') {
		await saveWebAppDraft(id, requireAccess);
		return { id, commit: (await findWebApp(id))?.draft?.saved ?? null };
	}
	const review = await reviewWebAppDraft(id, requireAccess);
	return {
		id,
		commit: review.commit,
		path: `/apps/devharbour/artifacts?review=${review.id}`,
		next: 'Ask the operator to review and apply the publish.'
	};
}

/** Dispatch the authenticated artifact tool set. Keep unexpected Git, Docker, or filesystem diagnostics private. */
async function dispatch(name: string, input: unknown): Promise<ToolResult> {
	if (!artifactTools.some((tool) => tool.name === name)) return callTool(name, input);
	try {
		const data = await artifactCall(name, input);
		return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
	} catch (cause) {
		const text =
			cause instanceof Error &&
			!('code' in cause) &&
			!('statusCode' in cause) &&
			(cause.constructor === Error || cause instanceof BrainAccessError)
				? cause.message
				: 'Could not complete the artifact action.';
		return { content: [{ type: 'text', text }], isError: true };
	}
}

/** Register tools on both authenticated MCP listeners. */
export function handleArtifactMcp(message: unknown) {
	return handleMcpMessage(message, dispatch, artifactTools);
}

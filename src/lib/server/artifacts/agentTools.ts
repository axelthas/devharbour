import { fetchAiChat } from '../aiRuntime.js';
import { isAgentSession } from '../agentSessions.js';
import { BrainAccessError, createGrant, liveGrant } from '../brain/access.js';
import { analyzeExposure, requiresAcceptance } from '../brain/exposure.js';
import { brainDocker, brainState } from '../brain/state.js';
import type { BrainGrantTarget } from '../brain/access.js';
import { handleMcpMessage } from '../brain/mcp.js';
import { callTool, type ToolDefinition, type ToolResult } from '../brain/tools.js';
import { pageLibrary } from './pages.js';
import {
	appSummary,
	replaceWebAppPreview,
	connectWebAppNetwork,
	createWebApp,
	disconnectWebAppNetwork,
	editWebApp,
	findWebApp,
	listWebApps,
	reviewWebAppDraft,
	saveWebAppDraft,
	webAppNetworks
} from './webapps.js';

const ID = /^[a-f0-9]{64}$/;
const SESSION = /^ses[A-Za-z0-9_-]{1,120}$/;
const MAX_PAGE_TOOL = 48_000;
const clientId = { type: 'string', minLength: 64, maxLength: 64 };
const grantId = { type: 'string', minLength: 1, maxLength: 64 };

/** Tools for authenticated DevHarbour MCP clients. Only a verified app draft can receive shell access without a review. */
const artifactTools: ToolDefinition[] = [
	{
		name: 'artifact_create',
		title: 'Create an artifact',
		description:
			'Create a central Page or a web app from the fixed template. A new web app starts its draft and returns a target_id for execute in /app.',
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
		name: 'artifact_set_preview',
		title: 'Set an artifact card image',
		description:
			'Set the library and marketplace card image of a web app or Page. Provide a 16:10 PNG, ideally 1280×800, base64 encoded and at most 700 KB decoded. It does not change app code; the next marketplace publication includes it.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id', 'png_base64'],
			properties: { id: clientId, png_base64: { type: 'string', minLength: 44, maxLength: 960000 } }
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
		name: 'artifact_update',
		title: 'Update a Page',
		description:
			'Stage replacement HTML in a Page working copy without committing. The operator reviews and commits it. Use commit_message to suggest a commit message.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id', 'html'],
			properties: {
				id: clientId,
				html: { type: 'string', maxLength: MAX_PAGE_TOOL },
				commit_message: { type: 'string', maxLength: 4096 }
			}
		}
	},
	{
		name: 'artifact_networks',
		title: 'List web app networks',
		description:
			'List the Docker networks of a web app: the managed internet network, the connected networks, and the networks it can join.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id'],
			properties: { id: clientId }
		}
	},
	{
		name: 'artifact_connect_network',
		title: 'Connect a web app to a network',
		description:
			'Connect the draft and published runners of a web app to a local Docker bridge, macvlan or ipvlan network, by name or ID. Running runners join at once; later runners join at start.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id', 'network'],
			properties: { id: clientId, network: { type: 'string', minLength: 1, maxLength: 128 } }
		}
	},
	{
		name: 'artifact_disconnect_network',
		title: 'Disconnect a web app from a network',
		description:
			'Disconnect the draft and published runners of a web app from one of its connected Docker networks.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id', 'network'],
			properties: { id: clientId, network: { type: 'string', minLength: 1, maxLength: 128 } }
		}
	},
	{
		name: 'artifact_edit',
		title: 'Edit a web app draft',
		description:
			'Start the draft of a web app and receive a target_id for execute in /app. The draft has internet access and joins the connected Docker networks of the app. It has no secrets, service bindings or Docker access. Publishing still needs the operator.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id'],
			properties: {
				id: clientId,
				goal: {
					type: 'string',
					minLength: 1,
					maxLength: 200,
					description: 'Optional overall goal shown in the artifact activity view.'
				}
			}
		}
	},
	{
		name: 'artifact_save',
		title: 'Commit web app changes',
		description:
			'Commit reviewed files from the app draft. Use commit_message to explain what changed and why. This does not tag or publish a version. Requires the draft target_id from artifact_create, artifact_edit or list_targets.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id', 'target_id'],
			properties: {
				id: clientId,
				target_id: grantId,
				commit_message: { type: 'string', maxLength: 4096 }
			}
		}
	},
	{
		name: 'artifact_publish',
		title: 'Request a publish review',
		description:
			'Prepare a publish review of the saved draft. Only the operator can apply it. Requires the draft target_id from artifact_create, artifact_edit or list_targets.',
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
		name === 'artifact_networks'
			? ['id']
			: name === 'artifact_connect_network' || name === 'artifact_disconnect_network'
				? ['id', 'network']
				: name === 'artifact_create'
					? ['kind', 'name', 'html', 'session']
					: name === 'artifact_list'
						? []
						: name === 'artifact_status'
							? ['id']
							: name === 'artifact_edit'
								? ['id', 'goal']
								: name === 'artifact_update'
									? ['id', 'html', 'commit_message']
									: name === 'artifact_set_preview'
										? ['id', 'png_base64']
										: name === 'artifact_save'
											? ['id', 'target_id', 'commit_message']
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

/**
 * Start the draft of one web app and give the Agent access to only that draft.
 * The runner labels are checked again so no other container is granted without a review.
 */
async function openDraftAccess(id: string, goal?: string) {
	await editWebApp(id);
	const draft = (await findWebApp(id))?.draft;
	if (!draft?.active || !draft.container) throw new Error('The draft did not start.');
	// Inspect the runner here: the custom server cannot load the SvelteKit target module.
	const info = await brainDocker().getContainer(draft.container).inspect();
	const labels = info.Config?.Labels ?? {};
	if (
		!info.State?.Running ||
		labels['devharbour.artifact.role'] !== 'draft' ||
		labels['devharbour.artifact.id'] !== id
	)
		throw new Error('The draft runner could not be verified.');
	const user = info.Config?.User || 'root';
	const target: BrainGrantTarget = {
		containerId: info.Id,
		containerName: info.Name.replace(/^\//, ''),
		kind: 'service',
		startedAt: info.State.StartedAt,
		execUser: info.Config?.User || undefined,
		user,
		userSource: 'the image user',
		workdir: info.Config?.WorkingDir || '/app',
		exposure: analyzeExposure(info, user)
	};
	if (requiresAcceptance(target.exposure))
		throw new Error('This draft needs an operator review. Ask the operator to grant access.');
	const existing = [...brainState.grants.values()].find(
		(grant) => grant.containerId === target.containerId
	);
	const grant = existing ?? createGrant(target, 240);
	grant.artifactId = id;
	if (goal !== undefined) grant.artifactGoal = goal;
	return {
		target_id: grant.id,
		workdir: target.workdir ?? '/app',
		expires_at: new Date(grant.expiresAt).toISOString()
	};
}

/** Handle the artifact tools. Only a verified draft runner can be granted, and publishing stays with the operator. */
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
		const path = `/apps/devharbour/artifacts?app=${app.id}&draft=1`;
		try {
			const access = await openDraftAccess(app.id);
			return {
				...appSummary((await findWebApp(app.id)) ?? app),
				kind,
				path,
				...access,
				next: 'Edit the source in /app with execute and this target_id. Set description in /app/devharbour.app.json. Make a representative 1280×800 PNG card image and set it with artifact_set_preview (under 700 KB), or replace /app/preview.png. Then call artifact_save.'
			};
		} catch (cause) {
			const reason = cause instanceof Error ? cause.message : 'The draft did not start.';
			return { ...appSummary(app), kind, path, next: `${reason} Call artifact_edit to retry.` };
		}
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
	if (name === 'artifact_update') {
		const { html } = args;
		if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_PAGE_TOOL)
			throw new Error('Provide self-contained HTML of at most 48,000 bytes.');
		const updated = await pageLibrary.stage(id, html, args.commit_message);
		return { ...updated, path: `/apps/devharbour/artifacts?page=${id}&working=1` };
	}
	const app = await findWebApp(id);
	if (
		name === 'artifact_networks' ||
		name === 'artifact_connect_network' ||
		name === 'artifact_disconnect_network'
	) {
		if (!app) throw new Error('Web app not found.');
		if (name === 'artifact_networks') return { id, ...(await webAppNetworks(id)) };
		const { network } = args;
		if (typeof network !== 'string' || !network)
			throw new Error('Provide a Docker network name or ID.');
		const changed =
			name === 'artifact_connect_network'
				? await connectWebAppNetwork(id, network)
				: await disconnectWebAppNetwork(id, network);
		return { id, network: changed, ...(await webAppNetworks(id)) };
	}
	if (name === 'artifact_edit') {
		if (!app) throw new Error('Web app not found.');
		const goal = args.goal;
		if (goal !== undefined && (typeof goal !== 'string' || !goal.trim() || goal.length > 200))
			throw new Error('Provide an overall goal of 1 to 200 characters.');
		return {
			id,
			path: `/apps/devharbour/artifacts?app=${id}&draft=1`,
			...(await openDraftAccess(id, typeof goal === 'string' ? goal.trim() : undefined))
		};
	}
	if (name === 'artifact_set_preview') {
		const encoded = args.png_base64;
		if (
			typeof encoded !== 'string' ||
			encoded.length > 960000 ||
			!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
		)
			throw new Error('Provide a base64 PNG of at most 700 KB.');
		const image = Buffer.from(encoded, 'base64');
		if (image.length > 700 * 1024) throw new Error('Provide a base64 PNG of at most 700 KB.');
		if (app) await replaceWebAppPreview(id, image);
		else if ((await pageLibrary.list()).some((page) => page.id === id))
			await pageLibrary.replacePreview(id, image);
		else throw new Error('Artifact not found.');
		return { id, preview: 'saved', path: `/apps/devharbour/artifacts` };
	}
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
		await saveWebAppDraft(id, requireAccess, args.commit_message);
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

/** Load managed MCP connections from a fixed private file beside the host config. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import {
	addedRemoteTools,
	type GatewayConnection,
	type GatewayConnectionDetails,
	type GatewayProbe,
	type GatewaySettingsView
} from '../../settings/mcpGateway.js';
import {
	callHttpTool,
	discoverHttpTools,
	prepareHttpProvider,
	type UpstreamEndpoint
} from './upstreamHttp.js';
import {
	beginOAuth,
	finishOAuth,
	oauthIdentity,
	parseOAuth,
	saveOAuthToken,
	type GatewayOAuth,
	type OAuthConnection
} from './upstreamOAuth.js';
import type { McpProvider } from './upstreams.js';

const MAX_CONFIG_BYTES = 32_768;
const MAX_TOKEN_BYTES = 4096;
const MAX_CONNECTIONS = 8;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOOL = /^[A-Za-z0-9_.-]+$/;

interface Connection extends GatewayConnection {
	url: string;
	auth: 'none' | 'basic' | 'bearer' | 'oauth';
	oauth?: GatewayOAuth;
	username?: string;
	credentialVersion?: string;
	oauthVersion?: string;
}

/** Bound reads and reject symlinks, devices, and files accessible by group or others. */
async function privateFile(path: string, max: number): Promise<string> {
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.mode & 0o077 || stat.size > max)
			throw new Error('Invalid private MCP gateway file.');
		const result = Buffer.alloc(max + 1);
		let length = 0;
		while (length < result.length) {
			const { bytesRead } = await file.read(result, length, result.length - length, null);
			if (!bytesRead) break;
			length += bytesRead;
		}
		if (length > max) throw new Error('MCP gateway file is too large.');
		return result.subarray(0, length).toString('utf8');
	} finally {
		await file.close();
	}
}

/** Normalize the OAuth object read from the private manifest. */
function oauthOptions(value: unknown): GatewayOAuth {
	if (!value || typeof value !== 'object') throw new Error('OAuth client details are required.');
	const { issuer, clientId, scope } = value as Record<string, unknown>;
	return parseOAuth(issuer, clientId, scope);
}

/** Validate and normalize the configuration before any upstream request or credential read. */
function parseConnections(value: unknown): Connection[] {
	if (!Array.isArray(value) || value.length > MAX_CONNECTIONS)
		throw new Error('Invalid MCP gateway configuration.');
	const ids = new Set<string>();
	return value.map((row: unknown) => {
		if (!row || typeof row !== 'object' || Array.isArray(row))
			throw new Error('Invalid MCP gateway connection.');
		const {
			id,
			url,
			auth = 'none',
			oauth,
			username,
			credentialVersion,
			oauthVersion,
			enabled = false,
			audiences = [],
			allowed = []
		} = row as Record<string, unknown>;
		if (
			typeof id !== 'string' ||
			id.length > 32 ||
			!ID.test(id) ||
			ids.has(id) ||
			typeof url !== 'string' ||
			url.length > 2048 ||
			!URL.canParse(url) ||
			(auth !== 'none' && auth !== 'basic' && auth !== 'bearer' && auth !== 'oauth') ||
			(auth === 'basic' &&
				(typeof username !== 'string' ||
					!username ||
					username.length > 128 ||
					!/^[ -9;-~]+$/.test(username))) ||
			[credentialVersion, oauthVersion].some(
				(v) => v !== undefined && (typeof v !== 'string' || !/^[a-f0-9]{32}$/.test(v))
			) ||
			typeof enabled !== 'boolean' ||
			!Array.isArray(audiences) ||
			audiences.length > 2 ||
			audiences.some((v) => v !== 'local' && v !== 'remote') ||
			!Array.isArray(allowed) ||
			allowed.length > 200 ||
			allowed.some((v) => typeof v !== 'string' || v.length + id.length + 2 > 128 || !TOOL.test(v))
		)
			throw new Error('Invalid MCP gateway connection.');
		const parsed = new URL(url);
		if (
			(parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
			parsed.username ||
			parsed.password ||
			parsed.search ||
			parsed.hash ||
			(auth !== 'none' && parsed.protocol !== 'https:')
		)
			throw new Error('Invalid MCP gateway endpoint.');
		ids.add(id);
		return {
			id,
			url: parsed.href,
			auth,
			oauth: auth === 'oauth' ? oauthOptions(oauth) : undefined,
			username: auth === 'basic' ? String(username) : undefined,
			credentialVersion: credentialVersion as string | undefined,
			oauthVersion: oauthVersion as string | undefined,
			enabled,
			audiences: [...new Set(audiences)],
			allowed: [...new Set(allowed)]
		};
	});
}

/** Read a versioned snapshot without exposing addresses or credentials. */
async function readManifest(config = process.env.DEVHARBOUR_CONFIG) {
	const path = config && isAbsolute(config) ? join(dirname(config), 'mcp-upstreams.json') : null;
	try {
		const raw = path ? await privateFile(path, MAX_CONFIG_BYTES) : '[]';
		return {
			rows: parseConnections(JSON.parse(raw)),
			revision: createHash('sha256').update(raw).digest('hex'),
			path
		};
	} catch (error) {
		if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
			return { rows: [], revision: '', path };
		throw Object.assign(new Error('MCP gateway configuration is invalid or unreadable.'), {
			cause: error
		});
	}
}

/** Return the validated connections for read-only operations. */
async function connections(config?: string) {
	return (await readManifest(config)).rows;
}

/** Exclude host addresses and authentication details from browser responses. */
function redact({ id, enabled, audiences, allowed, auth }: Connection): GatewayConnection {
	return { id, enabled, audiences, allowed, ...(auth === 'oauth' ? { usesOAuth: true } : {}) };
}

/** Return redacted Settings data without contacting any upstream. */
function settingsView(
	rows: Connection[],
	revision: string,
	editable: boolean
): GatewaySettingsView {
	return { connections: rows.map(redact), revision, editable };
}

/** Report the current policy and the version that an editor must apply against. */
export async function gatewaySettingsView(): Promise<GatewaySettingsView> {
	const { rows, revision, path } = await readManifest();
	return settingsView(rows, revision, !!path && !!runtime.apply);
}

/** Read editable details without reading any stored credential. */
export async function gatewayConnectionDetails(
	id: string
): Promise<GatewayConnectionDetails | null> {
	const { rows, revision } = await readManifest();
	const row = rows.find((entry) => entry.id === id);
	return row
		? { url: row.url, auth: row.auth, username: row.username, oauth: row.oauth, revision }
		: null;
}

/** Validate credentials without normalizing meaningful password characters. */
function validCredential(auth: Connection['auth'], value: unknown): value is string {
	if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > MAX_TOKEN_BYTES)
		return false;
	return auth === 'bearer'
		? /^[A-Za-z0-9._~+/-]+=*$/.test(value)
		: Array.from(value).every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127);
}

/** Resolve a private credential path from a validated ID, not from browser input. */
function credentialPath(directory: string, id: string, version?: string) {
	return join(directory, `mcp-upstream-${id}${version ? `-${version}` : ''}.credential`);
}

/** Read the write-only Settings credential, with legacy host-token compatibility. */
async function gatewayCredential(row: Connection, config: string): Promise<string> {
	const directory = dirname(config);
	try {
		return await privateFile(
			credentialPath(directory, row.id, row.credentialVersion),
			MAX_TOKEN_BYTES
		);
	} catch (error) {
		if (
			row.credentialVersion ||
			!error ||
			typeof error !== 'object' ||
			!('code' in error) ||
			error.code !== 'ENOENT'
		)
			throw error;
		return (
			await privateFile(join(directory, `mcp-upstream-${row.id}.token`), MAX_TOKEN_BYTES)
		).trim();
	}
}

/** Name OAuth files by validated ID and generation; check the full binding on read. */
function oauthTokenPath(config: string, id: string, version?: string): string {
	return join(dirname(config), `mcp-oauth-${id}${version ? `.${version}` : ''}.json`);
}

/** Delete the secrets that Settings wrote for one connection. Host-supplied token files stay. */
async function removeSecrets(path: string, config: string | undefined, row: Connection) {
	if (row.auth === 'basic' || row.auth === 'bearer')
		await unlink(credentialPath(dirname(path), row.id, row.credentialVersion)).catch(() => {});
	if (row.oauth && config)
		await unlink(oauthTokenPath(config, row.id, row.oauthVersion)).catch(() => {});
}

/** Return a validated OAuth connection without accepting provider details from the request. */
async function oauthConnection(id: string, config: string): Promise<OAuthConnection> {
	const row = (await connections(config)).find((item) => item.id === id);
	if (!row?.oauth || row.enabled)
		throw new Error('Disable the OAuth connection before signing in.');
	return { id: row.id, url: row.url, oauth: row.oauth, version: row.oauthVersion };
}

/** Start or finish OAuth for a saved disabled connection and the current operator. */
export async function gatewayOAuth(
	body: Edit,
	origin: string,
	session: string,
	config = process.env.DEVHARBOUR_CONFIG
) {
	if (
		!config ||
		!isAbsolute(config) ||
		typeof body.id !== 'string' ||
		!ID.test(body.id) ||
		body.id.length > 32
	)
		throw new GatewayEditError('An OAuth connection ID is required.');
	const row = await oauthConnection(body.id, config);
	if (body.action === 'start' && Object.keys(body).length === 2)
		return beginOAuth(row, origin, session);
	if (
		body.action !== 'finish' ||
		Object.keys(body).length !== 4 ||
		typeof body.state !== 'string' ||
		!/^[A-Za-z0-9_-]{43}$/.test(body.state) ||
		typeof body.code !== 'string' ||
		!body.code.length ||
		body.code.length > 4096
	)
		throw new GatewayEditError('Invalid OAuth callback.');
	const ticket = await finishOAuth(row, origin, session, body.state, body.code);
	const current = await oauthConnection(row.id, config);
	if (oauthIdentity(current) !== ticket.identity) throw new Error('The connection changed.');
	await saveOAuthToken(oauthTokenPath(config, current.id, current.version), ticket);
	return { connected: true };
}

/** Only a fixed name derived from a validated ID can identify a credential file. */
async function endpoint(row: Connection, config?: string): Promise<UpstreamEndpoint> {
	if (row.auth === 'none') return { url: row.url };
	if (!config || !isAbsolute(config)) throw new Error('Managed MCP credentials are unavailable.');
	if (row.oauth) {
		const connection = { id: row.id, url: row.url, oauth: row.oauth, version: row.oauthVersion };
		const identity = oauthIdentity(connection);
		const saved = JSON.parse(
			await privateFile(oauthTokenPath(config, row.id, row.oauthVersion), 16_384)
		);
		if (
			saved.identity !== identity ||
			typeof saved.token !== 'string' ||
			saved.token.length > 8192 ||
			!/^[A-Za-z0-9._~+/-]+=*$/.test(saved.token) ||
			(saved.expires !== null && (typeof saved.expires !== 'number' || saved.expires <= Date.now()))
		)
			throw new Error('OAuth sign-in is required.');
		return { url: row.url, authorization: `Bearer ${saved.token}` };
	}

	const token = await gatewayCredential(row, config);
	if (!validCredential(row.auth, token)) throw new Error('Invalid upstream MCP credential.');
	const authorization =
		row.auth === 'basic'
			? `Basic ${Buffer.from(`${row.username}:${token}`).toString('base64')}`
			: `Bearer ${token}`;
	return { url: row.url, authorization };
}

/** Return only the Settings data intended for display. */
export async function listGatewayConnections(config?: string): Promise<GatewayConnection[]> {
	return (await connections(config)).map(redact);
}

/** Discover a configured connection by ID. Testing neither invokes nor publishes tools. */
export async function probeGatewayConnection(
	id: string,
	config = process.env.DEVHARBOUR_CONFIG
): Promise<GatewayProbe | null> {
	const row = (await connections(config)).find((entry) => entry.id === id);
	if (!row) return null;
	const tools = await discoverHttpTools(await endpoint(row, config));
	return {
		tools: [
			...new Set(
				tools
					.map((tool) => tool.name)
					.filter((name) => name.length + id.length + 2 <= 128 && TOOL.test(name))
			)
		].sort()
	};
}

type ManagedProvider = McpProvider & { target: string };
type Stage = (providers: readonly McpProvider[]) => () => void;

/** Identify the host-owned endpoint behind a cached catalog entry. */
function targetKey(row: Connection): string {
	return JSON.stringify([
		row.url,
		row.auth,
		row.username,
		row.oauth,
		row.credentialVersion,
		row.oauthVersion
	]);
}

/** Discover a provider and reject ambiguous tool names before activation. */
async function prepare(row: Connection, config: string | undefined): Promise<ManagedProvider> {
	const provider = await prepareHttpProvider(await endpoint(row, config), {
		prefix: row.id,
		enabled: true,
		audiences: row.audiences,
		allowed: row.allowed
	});
	const selected = provider.tools.filter((tool) => row.allowed.includes(tool.name));
	if (new Set(selected.map((tool) => tool.name)).size !== selected.length)
		throw new Error('Duplicate upstream MCP tool.');
	return {
		...provider,
		target: targetKey(row),
		...(row.oauth
			? {
					call: async (name: string, args: unknown) =>
						callHttpTool(await endpoint(row, config), name, args)
				}
			: {})
	};
}

/** Determine whether the policy has any tools to publish. */
function active(row: Connection): boolean {
	return row.enabled && row.audiences.length > 0 && row.allowed.length > 0;
}

/** Unavailable providers do not block startup or change another provider's exposure. */
export async function loadGatewayProviders(
	config = process.env.DEVHARBOUR_CONFIG
): Promise<ManagedProvider[]> {
	const outcomes = await Promise.allSettled(
		(await connections(config)).filter(active).map((row) => prepare(row, config))
	);
	return outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value] : []));
}

const editError = Symbol.for('devharbour.gatewayEditError');

/** Recognize operator-facing errors across the two production bundles. */
export function isGatewayEditError(error: unknown): error is GatewayEditError {
	return error instanceof Error && editError in error;
}

class GatewayEditError extends Error {
	readonly [editError] = true;
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

type Edit = Record<string, unknown>;
type Apply = (body: Edit) => Promise<GatewaySettingsView>;
// The custom MCP listeners and SvelteKit route are built separately, but live in one process.
const shared = globalThis as typeof globalThis & { __devharbourGatewayEditor?: { apply?: Apply } };
const runtime = (shared.__devharbourGatewayEditor ??= {});

/** Replace the manifest atomically; a failed write leaves the old file in place. */
async function persist(
	path: string,
	rows: Connection[],
	revision: string,
	config: string | undefined
) {
	const raw = JSON.stringify(rows, null, 2) + '\n';
	if (Buffer.byteLength(raw) > MAX_CONFIG_BYTES)
		throw new GatewayEditError('Gateway configuration is too large.');
	const temp = join(dirname(path), `.mcp-upstreams-${randomUUID()}.tmp`);
	const file = await open(temp, 'wx', 0o600);
	let moved = false;
	try {
		try {
			await file.writeFile(raw);
			await file.sync();
		} finally {
			await file.close();
		}
		if ((await readManifest(config)).revision !== revision)
			throw new GatewayEditError('Host configuration changed. Reload before applying.', 409);
		await rename(temp, path);
		moved = true;
	} finally {
		if (!moved) await unlink(temp).catch(() => {});
	}
	return createHash('sha256').update(raw).digest('hex');
}

/** The browser can edit policy on a known ID, never an endpoint or credential. */
function editedConnection(body: Edit, row: Connection): Connection {
	const allowed = ['revision', 'id', 'enabled', 'audiences', 'allowed', 'confirmRemote'];
	if (
		Object.keys(body).some((key) => !allowed.includes(key)) ||
		typeof body.enabled !== 'boolean' ||
		!Array.isArray(body.audiences) ||
		!Array.isArray(body.allowed) ||
		typeof body.confirmRemote !== 'boolean'
	)
		throw new GatewayEditError('Invalid gateway policy.');
	try {
		return parseConnections([
			{ ...row, enabled: body.enabled, audiences: body.audiences, allowed: body.allowed }
		])[0];
	} catch {
		throw new GatewayEditError('Invalid gateway policy.');
	}
}

/** Validate operator-entered details without contacting the server or reading a credential. */
function parseNewConnection(body: Edit): Connection {
	try {
		return parseConnections([
			{
				id: body.id,
				url: body.url,
				auth: body.auth,
				oauth: body.oauth,
				username: body.username,
				enabled: false,
				audiences: [],
				allowed: []
			}
		])[0];
	} catch {
		throw new GatewayEditError(
			'Enter a valid connection ID and MCP URL. Authentication requires HTTPS; Basic authentication requires a username; OAuth requires an HTTPS issuer and a public client ID.'
		);
	}
}

/** Create a private credential and roll it back if the manifest cannot be saved. */
async function persistConnection(
	path: string,
	rows: Connection[],
	revision: string,
	config: string | undefined,
	connection: Connection,
	credential: unknown
) {
	if (connection.auth === 'none' || connection.auth === 'oauth') {
		if (credential !== undefined)
			throw new GatewayEditError('Select an authentication type to store a credential.');
		return persist(path, rows, revision, config);
	}
	if (!validCredential(connection.auth, credential))
		throw new GatewayEditError('Enter a valid token or password for this authentication type.');
	const secret = credentialPath(dirname(path), connection.id, connection.credentialVersion);
	const file = await open(secret, 'wx', 0o600);
	let saved = false;
	try {
		try {
			await file.writeFile(credential);
			await file.sync();
		} finally {
			await file.close();
		}
		const savedRevision = await persist(path, rows, revision, config);
		saved = true;
		return savedRevision;
	} finally {
		if (!saved) await unlink(secret).catch(() => {});
	}
}

/** Install one live editor on the process that owns both MCP listeners. */
export function startGatewayEditor(stage: Stage, config = process.env.DEVHARBOUR_CONFIG) {
	let providers: ManagedProvider[] = [];
	let busy = false;
	const ready = loadGatewayProviders(config)
		.then((loaded) => {
			stage(loaded)();
			providers = loaded;
		})
		.catch(() =>
			console.warn(
				'[mcp] Upstream configuration could not be loaded; built-in tools remain available.'
			)
		);
	runtime.apply = async (body) => {
		if (busy) throw new GatewayEditError('Another gateway change is in progress.', 409);
		busy = true;
		try {
			await ready;
			const { rows, revision, path } = await readManifest(config);
			if (!path || body.revision !== revision)
				throw new GatewayEditError('Configuration changed. Reload before applying.', 409);
			if (body.action === 'add') {
				const fields = [
					'action',
					'revision',
					'id',
					'url',
					'auth',
					'username',
					'credential',
					'oauth'
				];
				if (Object.keys(body).some((key) => !fields.includes(key)))
					throw new GatewayEditError('Only connection details are accepted.');
				if (rows.length >= MAX_CONNECTIONS || rows.some((item) => item.id === body.id))
					throw new GatewayEditError('Connection already exists or the gateway is full.', 409);
				const connection = parseNewConnection(body);
				const updated = [...rows, connection];
				const savedRevision = await persistConnection(
					path,
					updated,
					revision,
					config,
					connection,
					body.credential
				);
				return settingsView(updated, savedRevision, true);
			}

			const row = rows.find((item) => item.id === body.id);
			if (!row) throw new GatewayEditError('Connection not configured.', 404);
			if (body.action === 'remove') {
				if (Object.keys(body).some((key) => !['action', 'revision', 'id'].includes(key)))
					throw new GatewayEditError('Only a connection ID is accepted.');
				// Unpublish first so no client can call a tool of a connection that no longer exists.
				const next = providers.filter((item) => item.prefix !== row.id);
				const publish = stage(next);
				const updated = rows.filter((item) => item.id !== row.id);
				const saved = await persist(path, updated, revision, config);
				publish();
				providers = next;
				await removeSecrets(path, config, row);
				return settingsView(updated, saved, true);
			}
			if (body.action === 'edit') {
				const fields = [
					'action',
					'revision',
					'id',
					'url',
					'auth',
					'username',
					'credential',
					'oauth'
				];
				if (Object.keys(body).some((key) => !fields.includes(key)))
					throw new GatewayEditError('Only connection details are accepted.');
				if (typeof body.auth !== 'string')
					throw new GatewayEditError('Select an authentication type.');
				const change = parseNewConnection(body);
				const bindingChanged =
					JSON.stringify([row.url, row.auth, row.username, row.oauth]) !==
					JSON.stringify([change.url, change.auth, change.username, change.oauth]);
				if (!bindingChanged && body.credential === undefined)
					return settingsView(rows, revision, true);
				const staticAuth = change.auth === 'basic' || change.auth === 'bearer';
				if (staticAuth && !validCredential(change.auth, body.credential))
					throw new GatewayEditError(
						'Enter a new token or password. Stored credentials are not reused for connection edits.'
					);
				if (!staticAuth && body.credential !== undefined)
					throw new GatewayEditError(
						'This authentication type does not accept a token or password.'
					);
				if (staticAuth) change.credentialVersion = randomUUID().replace(/-/g, '');
				if (change.oauth) change.oauthVersion = randomUUID().replace(/-/g, '');
				if (!bindingChanged) {
					change.audiences = row.audiences;
					change.allowed = row.allowed;
				}
				const next = providers.filter((item) => item.prefix !== row.id);
				const publish = stage(next);
				const updated = rows.map((item) => (item.id === row.id ? change : item));
				const saved = await persistConnection(
					path,
					updated,
					revision,
					config,
					change,
					body.credential
				);
				publish();
				providers = next;
				await removeSecrets(path, config, row);
				return settingsView(updated, saved, true);
			}

			const change = editedConnection(body, row);
			const current = providers.find((item) => item.prefix === row.id);
			const sameTarget = current?.target === targetKey(row);
			const removesOnly =
				active(row) &&
				change.audiences.every((value) => row.audiences.includes(value)) &&
				change.allowed.every((value) => row.allowed.includes(value)) &&
				(change.audiences.length < row.audiences.length ||
					change.allowed.length < row.allowed.length);
			const willPublish = active(change) && (sameTarget || !removesOnly);
			const before = sameTarget
				? {
						...row,
						enabled: current.enabled,
						audiences: [...current.audiences],
						allowed: [...current.allowed]
					}
				: { ...row, enabled: false };
			if (
				willPublish &&
				(addedRemoteTools(row, change).length || addedRemoteTools(before, change).length) &&
				!body.confirmRemote
			)
				throw new GatewayEditError('Review and confirm the remote tool exposure.', 422);
			const next = providers.filter((item) => item.prefix !== row.id);

			// A missing or stale catalog entry stays hidden when only approvals are removed.
			if (willPublish) {
				const reduction =
					sameTarget &&
					change.audiences.every((value) => current.audiences.includes(value)) &&
					change.allowed.every((value) => current.allowed.includes(value));
				if (reduction)
					next.push({ ...current, audiences: change.audiences, allowed: change.allowed });
				else {
					try {
						const provider = await prepare(change, config);
						if (!change.allowed.every((name) => provider.tools.some((tool) => tool.name === name)))
							throw new Error('Undiscovered tool.');
						next.push(provider);
					} catch {
						throw new GatewayEditError('Check the connection and select tools it advertises.', 422);
					}
				}
			}
			const publish = stage(next);
			const updated = rows.map((item) => (item.id === row.id ? change : item));
			const savedRevision = await persist(path, updated, revision, config);
			publish();
			providers = next;
			return settingsView(updated, savedRevision, true);
		} finally {
			busy = false;
		}
	};
}

/** Delegate the edit to the live listener owner rather than updating a bundled copy. */
export function applyGatewayPolicy(body: Edit): Promise<GatewaySettingsView> {
	if (!runtime.apply) throw new GatewayEditError('Live gateway editing is unavailable.', 503);
	return runtime.apply(body);
}

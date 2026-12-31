/** Load managed MCP connections from a fixed private file beside the host config. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { GatewayConnection, GatewayProbe } from '../../settings/mcpGateway.js';
import { discoverHttpTools, prepareHttpProvider, type UpstreamEndpoint } from './upstreamHttp.js';
import type { McpProvider } from './upstreams.js';

const MAX_CONFIG_BYTES = 32_768;
const MAX_TOKEN_BYTES = 4096;
const MAX_CONNECTIONS = 8;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOOL = /^[A-Za-z0-9_.-]+$/;

interface Connection extends GatewayConnection {
	url: string;
	auth: 'none' | 'basic' | 'bearer';
	username?: string;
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
			username,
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
			(auth !== 'none' && auth !== 'basic' && auth !== 'bearer') ||
			(auth === 'basic' &&
				(typeof username !== 'string' ||
					!username ||
					username.length > 128 ||
					!/^[ -9;-~]+$/.test(username))) ||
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
			username: auth === 'basic' ? String(username) : undefined,
			enabled,
			audiences: [...new Set(audiences)],
			allowed: [...new Set(allowed)]
		};
	});
}

/** A missing manifest is the default off state. Other invalid state must fail closed. */
async function connections(config = process.env.DEVHARBOUR_CONFIG): Promise<Connection[]> {
	if (!config || !isAbsolute(config)) return [];
	try {
		return parseConnections(
			JSON.parse(await privateFile(join(dirname(config), 'mcp-upstreams.json'), MAX_CONFIG_BYTES))
		);
	} catch (error) {
		if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
		throw Object.assign(new Error('MCP gateway configuration is invalid or unreadable.'), {
			cause: error
		});
	}
}

/** Only a fixed name derived from a validated ID can identify a credential file. */
async function endpoint(row: Connection, config?: string): Promise<UpstreamEndpoint> {
	if (row.auth === 'none') return { url: row.url };
	if (!config || !isAbsolute(config)) throw new Error('Managed MCP credentials are unavailable.');
	const token = (
		await privateFile(join(dirname(config), `mcp-upstream-${row.id}.token`), MAX_TOKEN_BYTES)
	).trim();
	if (!token || /[^\x21-\x7e]/.test(token)) throw new Error('Invalid upstream MCP credential.');
	const authorization =
		row.auth === 'basic'
			? `Basic ${Buffer.from(`${row.username}:${token}`).toString('base64')}`
			: `Bearer ${token}`;
	return { url: row.url, authorization };
}

/** Return only the Settings data intended for display. */
export async function listGatewayConnections(config?: string): Promise<GatewayConnection[]> {
	return (await connections(config)).map(({ id, enabled, audiences, allowed }) => ({
		id,
		enabled,
		audiences,
		allowed
	}));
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

/** Unavailable providers do not block startup or change another provider's exposure. */
export async function loadGatewayProviders(
	config = process.env.DEVHARBOUR_CONFIG
): Promise<McpProvider[]> {
	const active = (await connections(config)).filter(
		(row) => row.enabled && row.audiences.length && row.allowed.length
	);
	const outcomes = await Promise.allSettled(
		active.map(async (row) => {
			const provider = await prepareHttpProvider(await endpoint(row, config), {
				prefix: row.id,
				enabled: true,
				audiences: row.audiences,
				allowed: row.allowed
			});
			const selected = provider.tools.filter((tool) => row.allowed.includes(tool.name));
			if (new Set(selected.map((tool) => tool.name)).size !== selected.length)
				throw new Error('Duplicate upstream MCP tool.');
			return provider;
		})
	);
	return outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value] : []));
}

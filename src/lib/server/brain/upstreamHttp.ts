/** Streamable HTTP transport for operator-approved MCP endpoints. No browser-facing API. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDefinition } from './tools.js';
import type { McpProvider } from './upstreams.js';

const DEADLINE_MS = 8000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_PAGES = 10;
const MAX_TOOLS = 200;

export interface UpstreamEndpoint {
	/** Validated operator configuration, never derived from a tool call. */
	url: string;
	/** Server-owned upstream credential. Never pass the inbound Authorization header. */
	authorization?: string;
}

/** Reject ambiguous URLs and require TLS whenever a credential will be sent. */
function endpointUrl(endpoint: UpstreamEndpoint): URL {
	let url: URL;
	try {
		url = new URL(endpoint.url);
	} catch {
		throw new Error('Invalid upstream MCP endpoint.');
	}
	if (
		!['https:', 'http:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.hash ||
		url.search ||
		(endpoint.authorization && url.protocol !== 'https:')
	)
		throw new Error('Invalid upstream MCP endpoint or insecure authentication.');
	return url;
}

/** Bound both JSON and streamed responses before they reach the SDK parser. */
function limitResponse(response: Response): Response {
	if (!response.body) return response;
	let bytes = 0;
	const body = response.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				bytes += chunk.byteLength;
				if (bytes > MAX_RESPONSE_BYTES)
					controller.error(new Error('Upstream MCP response too large.'));
				else controller.enqueue(chunk);
			}
		})
	);
	return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers
	});
}

/** Use a bounded session for one discovery or call. Never replay a failed tool call. */
async function withClient<T>(
	endpoint: UpstreamEndpoint,
	use: (client: Client) => Promise<T>
): Promise<T> {
	const url = endpointUrl(endpoint);
	const signal = AbortSignal.timeout(DEADLINE_MS);
	const client = new Client({ name: 'devharbour-gateway', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(url, {
		requestInit: endpoint.authorization
			? { headers: { Authorization: endpoint.authorization } }
			: {},
		fetch: async (input, init) => {
			const target = new URL(input instanceof Request ? input.url : input);
			if (target.href !== url.href) throw new Error('Unexpected upstream MCP destination.');
			const requestSignal = init?.signal ? AbortSignal.any([signal, init.signal]) : signal;
			return limitResponse(
				await fetch(input, { ...init, redirect: 'error', signal: requestSignal })
			);
		},
		reconnectionOptions: {
			maxRetries: 0,
			initialReconnectionDelay: 0,
			maxReconnectionDelay: 0,
			reconnectionDelayGrowFactor: 1
		}
	});
	try {
		await client.connect(transport, { signal, timeout: DEADLINE_MS });
		return await use(client);
	} finally {
		if (transport.sessionId) await transport.terminateSession().catch(() => {});
		await client.close();
	}
}

/** Discover a bounded catalog without registering or calling any tool. */
export function discoverHttpTools(endpoint: UpstreamEndpoint): Promise<ToolDefinition[]> {
	return withClient(endpoint, async (client) => {
		if (!client.getServerCapabilities()?.tools)
			throw new Error('Upstream MCP server has no tools capability.');
		const tools: ToolDefinition[] = [];
		const cursors = new Set<string>();
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const result = await client.listTools(cursor === undefined ? undefined : { cursor }, {
				timeout: DEADLINE_MS
			});
			if (tools.length + result.tools.length > MAX_TOOLS)
				throw new Error('Upstream MCP tool catalog too large.');
			for (const tool of result.tools) {
				tools.push({
					name: tool.name,
					title: tool.title ?? tool.name,
					description: tool.description ?? '',
					inputSchema: tool.inputSchema
				});
			}
			cursor = result.nextCursor;
			if (cursor === undefined) return tools;
			if (cursors.has(cursor)) throw new Error('Upstream MCP tool catalog repeats a cursor.');
			cursors.add(cursor);
		}
		throw new Error('Upstream MCP tool catalog has too many pages.');
	});
}

/** Call one tool selected by the registry, not an arbitrary JSON-RPC method. */
export function callHttpTool(
	endpoint: UpstreamEndpoint,
	name: string,
	input: unknown
): Promise<CallToolResult> {
	if (
		input !== undefined &&
		(input === null || typeof input !== 'object' || Array.isArray(input))
	) {
		return Promise.resolve({
			isError: true,
			content: [{ type: 'text', text: 'Tool arguments must be an object.' }]
		});
	}
	return withClient(endpoint, async (client) => {
		const result = await client.callTool(
			{ name, arguments: input as Record<string, unknown> | undefined },
			CallToolResultSchema,
			{ timeout: DEADLINE_MS }
		);
		return CallToolResultSchema.parse(result);
	});
}

type HttpProviderPolicy = Pick<McpProvider, 'prefix' | 'enabled' | 'allowed' | 'audiences'>;

/** Prepare a provider without publishing it. Only the registry can expose its approved tools. */
export async function prepareHttpProvider(
	endpoint: UpstreamEndpoint,
	policy: HttpProviderPolicy
): Promise<McpProvider> {
	const target = { ...endpoint };
	const snapshot = { ...policy, allowed: [...policy.allowed], audiences: [...policy.audiences] };
	const tools = snapshot.enabled ? await discoverHttpTools(target) : [];
	return { ...snapshot, tools, call: (name, input) => callHttpTool(target, name, input) };
}

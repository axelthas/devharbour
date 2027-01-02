/**
 * Minimal MCP server over JSON-RPC 2.0: initialize, ping, tools/list and tools/call. The
 * Streamable HTTP transport answers each POST with one JSON response; this server never
 * opens an SSE stream and never sends requests to the client.
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BRAIN_TOOLS, callTool, type ToolDefinition, type ToolResult } from './tools.js';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const SERVER_INFO = {
	name: 'devcontainer-dashboard',
	title: 'DevHarbour',
	version: '0.1.0'
};
const INSTRUCTIONS =
	'Call set_session at the start of each task with your agent name, optional chat name, and overall goal. Pass its work_id to later calls. Do not reuse a work_id for a different chat. Before using a target, call list_targets and use only operator-granted targets. When list_targets reports autogrant, open an available target with acquire_access only for the user task, work only inside that target, and call release_access when done. Acting tools require a short goal for each call. Read-only tools accept an optional goal. Keep secrets out of goals and names.';

type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
	jsonrpc: '2.0';
	id: JsonRpcId;
	result?: unknown;
	error?: { code: number; message: string };
}

type ToolCaller = (name: string, input: unknown) => Promise<ToolResult | CallToolResult>;

/** Build a JSON-RPC error response. */
function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
	return { jsonrpc: '2.0', id, error: { code, message } };
}

/** Plain object check that rejects arrays and null. */
function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Handle one JSON-RPC message. Returns null for notifications and client responses, which
 * the transport acknowledges with 202 Accepted.
 */
export async function handleMcpMessage(
	message: unknown,
	call: ToolCaller = callTool,
	extra: readonly ToolDefinition[] = [],
	audience: 'local' | 'remote' = 'remote'
): Promise<JsonRpcResponse | null> {
	const builtIn =
		audience === 'remote'
			? BRAIN_TOOLS
			: BRAIN_TOOLS.filter((tool) => !tool.name.startsWith('brimi_'));
	if (Array.isArray(message)) return rpcError(null, -32600, 'Batch requests are not supported');
	if (!isObject(message) || message.jsonrpc !== '2.0')
		return rpcError(null, -32600, 'Invalid JSON-RPC message');
	const rawId = message.id;
	const hasId = rawId !== undefined;
	if (hasId && typeof rawId !== 'string' && typeof rawId !== 'number')
		return rpcError(null, -32600, 'Invalid request id');
	const id: JsonRpcId = hasId ? (rawId as string | number) : null;
	if (typeof message.method !== 'string') {
		// A response to a server request; this server sends none.
		if (hasId && ('result' in message || 'error' in message)) return null;
		return rpcError(id, -32600, 'Invalid JSON-RPC message');
	}
	// Notifications (initialized, cancelled) need no reply.
	if (!hasId) return null;
	const params = message.params === undefined ? {} : message.params;
	if (!isObject(params)) return rpcError(id, -32602, 'params must be an object');
	try {
		switch (message.method) {
			case 'initialize': {
				const requested = params.protocolVersion;
				const protocolVersion =
					typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
						? requested
						: SUPPORTED_PROTOCOL_VERSIONS[0];
				return {
					jsonrpc: '2.0',
					id,
					result: {
						protocolVersion,
						capabilities: { tools: { listChanged: false } },
						serverInfo: SERVER_INFO,
						instructions:
							audience === 'remote'
								? `${INSTRUCTIONS} Use brimi_create for a native chat, not a shell. Keep the same work_id for brimi_send, brimi_read and brimi_stop.`
								: INSTRUCTIONS
					}
				};
			}
			case 'ping':
				return { jsonrpc: '2.0', id, result: {} };
			case 'tools/list':
				return { jsonrpc: '2.0', id, result: { tools: [...builtIn, ...extra] } };
			case 'tools/call': {
				const name = params.name;
				if (
					typeof name !== 'string' ||
					(!builtIn.some((tool) => tool.name === name) && !extra.some((tool) => tool.name === name))
				)
					return rpcError(id, -32602, `Unknown tool: ${String(name).slice(0, 64)}`);
				return { jsonrpc: '2.0', id, result: await call(name, params.arguments) };
			}
			default:
				return rpcError(id, -32601, 'Method not found');
		}
	} catch (cause) {
		console.error('[brain] MCP request failed', cause);
		return rpcError(id, -32603, 'Internal error');
	}
}

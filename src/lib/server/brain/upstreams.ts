/** List and call approved upstream MCP tools without changing the inbound MCP transport. */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { handleMcpMessage } from './mcp.js';
import { BRAIN_TOOLS, callTool, type ToolDefinition, type ToolResult } from './tools.js';

export type McpAudience = 'local' | 'remote';

/** A discovered upstream and the operator's explicit exposure policy. */
export interface McpProvider {
	prefix: string;
	enabled: boolean;
	audiences: readonly McpAudience[];
	allowed: readonly string[];
	tools: readonly ToolDefinition[];
	call(name: string, input: unknown): Promise<ToolResult | CallToolResult>;
}

interface Route {
	definition: ToolDefinition;
	call(input: unknown): Promise<ToolResult | CallToolResult>;
}

type Catalog = Record<McpAudience, Map<string, Route>>;
const providerName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const toolName = /^[A-Za-z0-9_.-]{1,128}$/;

/** Build independent catalogs. Unknown tools stay hidden and collisions fail closed. */
function buildCatalog(
	providers: readonly McpProvider[],
	extra: readonly ToolDefinition[]
): Catalog {
	const catalogs: Catalog = { local: new Map(), remote: new Map() };
	const reserved = new Set([...BRAIN_TOOLS, ...extra].map((tool) => tool.name));
	const prefixes = new Set<string>();
	for (const provider of providers) {
		if (!providerName.test(provider.prefix) || prefixes.has(provider.prefix)) {
			throw new Error('Invalid or duplicate MCP provider prefix');
		}
		prefixes.add(provider.prefix);
		if (!provider.enabled) continue;
		const allow = new Set(provider.allowed);
		const advertised = new Set<string>();
		const call = provider.call.bind(provider);
		for (const tool of provider.tools) {
			if (!allow.has(tool.name)) continue;
			const upstreamName = tool.name;
			const name = `${provider.prefix}__${upstreamName}`;
			if (!toolName.test(name) || reserved.has(name) || advertised.has(name)) {
				throw new Error('Invalid or duplicate MCP tool name');
			}
			advertised.add(name);
			const route: Route = {
				definition: { ...structuredClone(tool), name },
				call: (input) => call(upstreamName, input)
			};
			for (const audience of provider.audiences) catalogs[audience].set(name, route);
		}
	}
	return catalogs;
}

/** Return a safe tool error without disclosing an upstream URL or credential. */
function unavailable(): ToolResult {
	return { isError: true, content: [{ type: 'text', text: 'Upstream MCP server unavailable.' }] };
}

/** Bind the audience at listener creation, never from values supplied by the client. */
export function createMcpUpstreams(reserved: readonly ToolDefinition[] = []) {
	let catalogs = buildCatalog([], reserved);
	return {
		/** Reject an invalid replacement without changing the current policy. */
		replace(providers: readonly McpProvider[]) {
			catalogs = buildCatalog(providers, reserved);
		},
		/** Validate a replacement before its configuration is persisted. */
		stage(providers: readonly McpProvider[]) {
			const next = buildCatalog(providers, reserved);
			return () => {
				catalogs = next;
			};
		},
		/** Use one catalog snapshot for both tool validation and dispatch in each request. */
		handler(audience: McpAudience, baseCall = callTool, extra: readonly ToolDefinition[] = []) {
			return (message: unknown) => {
				const routes = catalogs[audience];
				return handleMcpMessage(
					message,
					async (name, input) => {
						const route = routes.get(name);
						if (!route) return baseCall(name, input);
						try {
							return await route.call(input);
						} catch {
							return unavailable();
						}
					},
					[...extra, ...Array.from(routes.values(), (route) => route.definition)],
					audience
				);
			};
		}
	};
}

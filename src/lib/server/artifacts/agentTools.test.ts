import { describe, expect, it } from 'vitest';
import { handleMcpMessage } from '../brain/mcp';
import { handleLocalArtifactMcp } from './agentTools';

/** Make one MCP call without opening a live server or grant. */
function request(method: string, params: Record<string, unknown> = {}) {
	return { jsonrpc: '2.0', id: 1, method, params };
}

describe('private artifact tools', () => {
	it('exposes a closed create schema only to the local Agent', async () => {
		const local = await handleLocalArtifactMcp(request('tools/list'));
		const external = await handleMcpMessage(request('tools/list'));
		const tools = (local?.result as { tools: { name: string; inputSchema: unknown }[] }).tools;
		expect(tools.find(({ name }) => name === 'artifact_create')?.inputSchema).toMatchObject({
			properties: { kind: { enum: ['page', 'webapp'] } }
		});
		expect(JSON.stringify(external?.result)).not.toContain('artifact_create');
		const disabled = await handleMcpMessage(
			request('tools/call', { name: 'artifact_create', arguments: {} })
		);
		expect(disabled?.error?.code).toBe(-32602);
	});

	it('rejects unrecognized types and writes with undeclared parameters', async () => {
		const wrongKind = await handleLocalArtifactMcp(
			request('tools/call', {
				name: 'artifact_create',
				arguments: { kind: 'service', name: 'Demo' }
			})
		);
		expect(wrongKind?.result).toMatchObject({ isError: true });
		const extra = await handleLocalArtifactMcp(
			request('tools/call', {
				name: 'artifact_publish',
				arguments: { id: 'a'.repeat(64), target_id: 'missing', apply: true }
			})
		);
		expect(extra?.result).toMatchObject({ isError: true });
	});
});

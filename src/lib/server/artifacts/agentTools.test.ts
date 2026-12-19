import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createBrainServer } from '../brain/gateway';
import { handleMcpMessage } from '../brain/mcp';
import { artifactTurn, endArtifactTurns, issueArtifactTurn } from './editorSession';
import { handleArtifactMcp, handleLocalArtifactMcp } from './agentTools';
import { createGrant, grantView, revokeGrant } from '../brain/access';

/** Make one MCP call without opening a live server or grant. */
function request(method: string, params: Record<string, unknown> = {}) {
	return { jsonrpc: '2.0', id: 1, method, params };
}

describe('authenticated artifact tools', () => {
	it('exposes the editor capability only to the private Brimi listener', async () => {
		const local = await handleLocalArtifactMcp(request('tools/list'));
		const remote = await handleArtifactMcp(request('tools/list'));
		expect(JSON.stringify(local?.result)).toContain('artifact_work');
		expect(JSON.stringify(remote?.result)).not.toContain('artifact_work');
	});

	it('binds a turn to one artifact and revokes it without affecting another session', () => {
		const first = issueArtifactTurn('ses_first', { kind: 'page', id: 'a'.repeat(64) });
		const second = issueArtifactTurn(
			'ses_second',
			{ kind: 'webapp', id: 'b'.repeat(64) },
			'g_other'
		);
		try {
			expect(artifactTurn(first).editor).toEqual({ kind: 'page', id: 'a'.repeat(64) });
			expect(endArtifactTurns('ses_first')).toEqual([]);
			expect(() => artifactTurn(first)).toThrow('no longer active');
			expect(artifactTurn(second).grant).toBe('g_other');
		} finally {
			endArtifactTurns('ses_first');
			endArtifactTurns('ses_second');
		}
	});

	it('adds a closed create schema to the configured artifact handler', async () => {
		const local = await handleArtifactMcp(request('tools/list'));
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

	it('exposes an optional overall artifact goal without weakening the edit schema', async () => {
		const reply = await handleArtifactMcp(request('tools/list'));
		const tools = (reply?.result as { tools: { name: string; inputSchema: unknown }[] }).tools;
		expect(tools.find(({ name }) => name === 'artifact_edit')?.inputSchema).toMatchObject({
			additionalProperties: false,
			required: ['id'],
			properties: { goal: { type: 'string', minLength: 1, maxLength: 200 } }
		});
	});

	it('includes the verified artifact and reported goal in the operator grant view', () => {
		const grant = createGrant(
			{
				containerId: 'a'.repeat(64),
				containerName: 'artifact-test',
				kind: 'service',
				startedAt: '2026-01-01T00:00:00.000Z',
				user: 'node',
				userSource: 'image',
				exposure: [],
				artifactId: 'b'.repeat(64),
				artifactGoal: 'Improve the flight board'
			},
			15
		);
		try {
			expect(grantView(grant)).toMatchObject({
				artifactId: 'b'.repeat(64),
				artifactGoal: 'Improve the flight board'
			});
		} finally {
			revokeGrant(grant.id, 'test complete');
		}
	});

	it('exposes artifact tools over the bearer-authenticated external transport', async () => {
		const token = 'artifact-test-token';
		const server = createBrainServer({ token, port: 0 }, handleArtifactMcp, false);
		try {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const addr = server.address();
			if (!addr || typeof addr === 'string') throw new Error('Expected TCP listener.');
			const endpoint = `http://127.0.0.1:${addr.port}/mcp`;
			const body = JSON.stringify(request('tools/list'));
			const unauthorized = await fetch(endpoint, { method: 'POST', body });
			expect(unauthorized.status).toBe(401);
			const authorized = await fetch(endpoint, {
				method: 'POST',
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body
			});
			expect(authorized.status).toBe(200);
			const reply = (await authorized.json()) as { result: { tools: { name: string }[] } };
			expect(reply.result.tools.map(({ name }) => name)).toEqual(
				expect.arrayContaining([
					'artifact_create',
					'artifact_save',
					'artifact_publish',
					'list_targets',
					'execute'
				])
			);
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it('rejects unrecognized types and writes with undeclared parameters', async () => {
		const wrongKind = await handleArtifactMcp(
			request('tools/call', {
				name: 'artifact_create',
				arguments: { kind: 'service', name: 'Demo' }
			})
		);
		expect(wrongKind?.result).toMatchObject({ isError: true });
		const extra = await handleArtifactMcp(
			request('tools/call', {
				name: 'artifact_publish',
				arguments: { id: 'a'.repeat(64), target_id: 'missing', apply: true }
			})
		);
		expect(extra?.result).toMatchObject({ isError: true });
	});
});

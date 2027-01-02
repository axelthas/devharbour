/** Test the real Streamable HTTP client against local MCP fixtures only. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { discoverHttpTools, prepareHttpProvider } from '../../src/lib/server/brain/upstreamHttp.ts';
import { loadBrain } from './brain-harness.mjs';

/** Listen on loopback and clean up connections after the test. */
async function fixture(t, handler) {
	const server = createServer(handler);
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => {
		server.closeAllConnections();
		return new Promise((resolve) => server.close(resolve));
	});
	return { url: `http://127.0.0.1:${server.address().port}/mcp` };
}

/** Return a tool with the minimum MCP schema. */
function tool(name) {
	return { name, inputSchema: { type: 'object' } };
}

test('discovers paginated tools and calls through JSON and SSE with session cleanup', async (t) => {
	const seen = [];
	let initializations = 0;
	const endpoint = await fixture(t, async (request, response) => {
		if (request.method === 'GET') return response.writeHead(405).end();
		const session = request.headers['mcp-session-id'];
		if (request.method === 'DELETE') {
			seen.push(['close', session]);
			return response.writeHead(204).end();
		}
		let body = '';
		for await (const chunk of request) body += chunk;
		const { id, method, params } = JSON.parse(body);
		seen.push([method, session, params]);
		if (method === 'notifications/initialized') return response.writeHead(202).end();
		const result =
			method === 'initialize'
				? {
						protocolVersion: params.protocolVersion,
						capabilities: { tools: {} },
						serverInfo: { name: 'fixture', version: '1' }
					}
				: method === 'tools/list'
					? params?.cursor
						? { tools: [tool('getJob')] }
						: { tools: [tool('getJobs')], nextCursor: 'next' }
					: { content: [{ type: 'text', text: 'idle' }], structuredContent: { status: 'idle' } };
		const payload = JSON.stringify({ jsonrpc: '2.0', id, result });
		if (method === 'tools/call') {
			return response
				.writeHead(200, { 'Content-Type': 'text/event-stream' })
				.end(`event: message\ndata: ${payload}\n\n`);
		}
		if (method === 'initialize')
			response.setHeader('Mcp-Session-Id', `fixture-${++initializations}`);
		return response.writeHead(200, { 'Content-Type': 'application/json' }).end(payload);
	});
	const brain = await loadBrain();
	t.after(brain.cleanup);
	const registry = brain.upstreams.createMcpUpstreams();
	const handle = registry.handler('local');
	const draft = await prepareHttpProvider(endpoint, {
		prefix: 'jenkins',
		enabled: true,
		allowed: ['getJob'],
		audiences: ['local']
	});
	assert.deepEqual(
		draft.tools.map(({ name }) => name),
		['getJobs', 'getJob']
	);
	assert.ok(!seen.some(([method]) => method === 'tools/call'));
	const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
	assert.ok(!(await handle(list)).result.tools.some(({ name }) => name.startsWith('jenkins__')));
	registry.replace([draft]);
	assert.deepEqual(
		(await handle(list)).result.tools
			.filter(({ name }) => name.startsWith('jenkins__'))
			.map(({ name }) => name),
		['jenkins__getJob']
	);
	const reply = await handle({
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: {
			name: 'jenkins__getJob',
			arguments: { name: 'example' }
		}
	});
	assert.deepEqual(reply.result.structuredContent, { status: 'idle' });
	assert.deepEqual(
		seen.find(([method]) => method === 'tools/call'),
		['tools/call', 'fixture-2', { name: 'getJob', arguments: { name: 'example' } }]
	);
	assert.deepEqual(
		seen.filter(([method]) => method === 'close'),
		[
			['close', 'fixture-1'],
			['close', 'fixture-2']
		]
	);
});

test('refuses redirects and does not send credentials over plain HTTP', async (t) => {
	let destinationHits = 0;
	const destination = await fixture(t, (_request, response) => {
		destinationHits++;
		response.writeHead(500).end();
	});
	let sourceHits = 0;
	const endpoint = await fixture(t, (_request, response) => {
		sourceHits++;
		response.writeHead(307, { Location: destination.url }).end();
	});
	await assert.rejects(discoverHttpTools(endpoint));
	await assert.rejects(
		discoverHttpTools({ ...endpoint, authorization: 'Basic fixture-only' }),
		/insecure authentication/
	);
	assert.equal(sourceHits, 1);
	assert.equal(destinationHits, 0);
});

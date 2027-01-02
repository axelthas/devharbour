/** Test the authenticated MCP contract without a model, Docker, or real Brimi data. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { loadBrain } from './brain-harness.mjs';

let brain;
let scratch;
const goal = 'Check external Brimi chat visibility.';
const req = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });

before(async () => {
	scratch = await mkdtemp(join(tmpdir(), 'brain-brimi-test-'));
	process.env.DASHBOARD_AGENT_ROOT = scratch;
	process.env.ORIGIN = 'https://dashboard.example';
	brain = await loadBrain();
});
after(async () => {
	await brain?.cleanup();
	if (scratch) await rm(scratch, { recursive: true, force: true });
});

/** Call the external tool using the real MCP transport dispatcher. */
async function call(name, args) {
	const rpc = await brain.mcp.handleMcpMessage(req('tools/call', { name, arguments: args }));
	assert.equal(rpc.error, undefined);
	return rpc.result;
}

/** Start a separate external work scope. */
async function work() {
	return (await call('set_session', { agent: 'ClickUp Brain', goal })).structuredContent.work_id;
}

test('Brimi cannot discover or invoke external session tools through its local listener', async () => {
	const registry = brain.upstreams.createMcpUpstreams();
	const local = registry.handler('local');
	const remote = registry.handler('remote');
	const list = req('tools/list');
	assert.ok((await remote(list)).result.tools.some((tool) => tool.name === 'brimi_create'));
	assert.ok(!(await local(list)).result.tools.some((tool) => tool.name.startsWith('brimi_')));
	assert.equal((await local(req('tools/call', { name: 'brimi_create' }))).error.code, -32602);
});

test('creates one idle native chat, supports retry, and scopes the whole lifecycle to the work', async () => {
	const calls = [];
	let info;
	let prompt;
	globalThis.__brainTestChatFetch = async (path, init) => {
		calls.push(path);
		if (path === '/api/session') {
			info = { id: 'ses_example', ...JSON.parse(init.body) };
			return Response.json({ data: info });
		}
		if (path === '/api/session/ses_example') return Response.json({ data: info });
		if (path === '/api/session/ses_example/prompt') {
			prompt = JSON.parse(init.body);
			return Response.json({ data: { id: prompt.id } });
		}
		if (path === '/api/session/ses_example/interrupt') return new Response(null, { status: 204 });
		if (path === '/api/session/active') return Response.json({ data: { ses_example: true } });
		if (path === '/api/session/ses_example/inbox') return Response.json({ data: [{}] });
		if (path.startsWith('/api/session/ses_example/message?')) {
			return Response.json({
				data: [
					{
						id: 'msg_answer',
						type: 'assistant',
						content: [
							{ type: 'reasoning', text: 'private' },
							{ type: 'tool', input: 'secret' },
							{ type: 'text', text: 'Hello' }
						]
					},
					{ ...prompt, type: 'user' }
				],
				cursor: 'older'
			});
		}
		throw new Error(`Unexpected native route ${path}`);
	};
	const workId = await work();
	const otherWork = await work();
	const start = { work_id: workId, title: 'Brain visibility test', request_id: 'launch', goal };
	const [first, repeat] = await Promise.all([
		call('brimi_create', start),
		call('brimi_create', start)
	]);
	assert.deepEqual(first, repeat);
	assert.deepEqual(calls, ['/api/session']);
	assert.equal(
		first.structuredContent.url,
		'https://dashboard.example/apps/devharbour/agent?session=ses_example'
	);
	assert.deepEqual(info.metadata.devharbour, {
		agent: true,
		worksIn: [],
		tools: { devharbour: 'off', openwork: 'off', web: 'off' },
		allowed: [],
		externalBrimi: true
	});
	assert.equal(info.permissions[0].effect, 'deny');
	assert.equal((await call('brimi_create', { ...start, title: 'Different' })).isError, true);
	const scope = { session_id: 'ses_example', work_id: workId };
	for (const [name, args] of [
		['brimi_read', {}],
		['brimi_send', { goal, request_id: 'foreign', text: 'No' }],
		['brimi_stop', { goal }]
	]) {
		assert.equal((await call(name, { ...scope, ...args, work_id: otherWork })).isError, true);
	}
	assert.deepEqual(calls, ['/api/session']);
	const send = { ...scope, goal, request_id: 'hello', text: 'Say hello.' };
	const [reply, retry] = await Promise.all([call('brimi_send', send), call('brimi_send', send)]);
	assert.deepEqual(reply, retry);
	assert.equal(reply.structuredContent.accepted, true);
	assert.equal(calls.filter((path) => path.endsWith('/prompt')).length, 1);
	assert.equal((await call('brimi_send', { ...send, text: 'Different' })).isError, true);
	const snapshot = (await call('brimi_read', { ...scope, cursor: 'older' })).structuredContent;
	assert.equal(snapshot.busy, true);
	assert.equal(snapshot.queued, 1);
	assert.equal(snapshot.cursor, 'older');
	assert.ok(calls.some((path) => path.includes('cursor=older')));
	assert.deepEqual(
		snapshot.messages.map(({ role, text }) => [role, text]),
		[
			['assistant', 'Hello'],
			['user', 'Say hello.']
		]
	);
	assert.equal(
		(await call('brimi_stop', { ...scope, goal })).structuredContent.interrupt_requested,
		true
	);
	info.archived = true;
	assert.equal((await call('brimi_read', scope)).isError, true);
});

import { callWithWork } from './brain-harness.mjs';
/**
 * MCP protocol regressions for the Brain endpoint.
 * Run: node --experimental-strip-types --test scripts/tests/brain-mcp.test.mjs
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fakeDocker, loadBrain, runningContainer } from './brain-harness.mjs';

let brain;
before(async () => {
	brain = await loadBrain();
});
after(() => brain.cleanup());

const request = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });

test('initialize negotiates a supported protocol version and announces tools only', async () => {
	const { handleMcpMessage } = brain.mcp;
	const known = await handleMcpMessage(request('initialize', { protocolVersion: '2025-06-18' }));
	assert.equal(known.result.protocolVersion, '2025-06-18');
	assert.deepEqual(known.result.capabilities, { tools: { listChanged: false } });
	assert.match(known.result.instructions, /list_targets/);
	const future = await handleMcpMessage(request('initialize', { protocolVersion: '2099-01-01' }));
	assert.equal(future.result.protocolVersion, brain.mcp.SUPPORTED_PROTOCOL_VERSIONS[0]);
});

test('the tool set is fixed and offers no Docker, host or authorization tools', async () => {
	const reply = await brain.mcp.handleMcpMessage(request('tools/list'));
	assert.deepEqual(
		reply.result.tools.map((tool) => tool.name),
		[
			'set_session',
			'brimi_create',
			'brimi_send',
			'brimi_read',
			'brimi_stop',
			'prepare_file_upload',
			'list_targets',
			'capture_screenshot',
			'interact_display',
			'start_display_recording',
			'navigate_browser',
			'read_browser_page',
			'act_in_browser',
			'get_display_recording',
			'stop_display_recording',
			'open_shell',
			'execute',
			'read_output',
			'write_stdin',
			'cancel_execution',
			'acquire_access',
			'release_access',
			'request_more_time'
		]
	);
	// acquire_access takes a target and a duration; it has no options that widen a grant.
	const acquire = reply.result.tools.find((tool) => tool.name === 'acquire_access');
	assert.deepEqual(Object.keys(acquire.inputSchema.properties).sort(), [
		'goal',
		'minutes',
		'target',
		'work_id'
	]);
	for (const tool of reply.result.tools) assert.equal(tool.inputSchema.type, 'object');
	// The dashboard shows each command under the goal that Brain gives for it.
	const execute = reply.result.tools.find((tool) => tool.name === 'execute');
	assert.ok(execute.inputSchema.required.includes('goal'));
});

test('notifications and client responses are acknowledged without a reply', async () => {
	const { handleMcpMessage } = brain.mcp;
	assert.equal(
		await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }),
		null
	);
	assert.equal(await handleMcpMessage({ jsonrpc: '2.0', id: 7, result: {} }), null);
});

test('malformed messages, batches and unknown methods are JSON-RPC errors', async () => {
	const { handleMcpMessage } = brain.mcp;
	assert.equal((await handleMcpMessage([request('ping')])).error.code, -32600);
	assert.equal(
		(await handleMcpMessage({ jsonrpc: '1.0', id: 1, method: 'ping' })).error.code,
		-32600
	);
	assert.equal(
		(await handleMcpMessage({ jsonrpc: '2.0', id: {}, method: 'ping' })).error.code,
		-32600
	);
	assert.equal((await handleMcpMessage(request('resources/list'))).error.code, -32601);
	assert.equal((await handleMcpMessage(request('ping', []))).error.code, -32602);
	assert.deepEqual((await handleMcpMessage(request('ping', undefined, 'a'))).result, {});
});

test('tools/call rejects unknown tools before calling anything', async () => {
	let called = false;
	const reply = await brain.mcp.handleMcpMessage(
		request('tools/call', { name: 'docker_run' }),
		() => {
			called = true;
		}
	);
	assert.equal(reply.error.code, -32602);
	assert.equal(called, false);
});

test('tool failures become tool errors, and unexpected failures stay internal', async () => {
	const failing = async () => {
		throw new Error('secret detail');
	};
	const reply = await brain.mcp.handleMcpMessage(
		request('tools/call', { name: 'list_targets', arguments: {} }),
		failing
	);
	assert.equal(reply.error.code, -32603);
	assert.doesNotMatch(JSON.stringify(reply), /secret detail/);
	const input = await brain.mcp.handleMcpMessage(
		request('tools/call', { name: 'list_targets', arguments: { extra: 1 } })
	);
	assert.equal(input.result.isError, true);
	assert.match(input.result.content[0].text, /Unknown arguments: extra/);
});

test('regular operator grant derives both permissions from eligible Docker metadata', async () => {
	const id = '7'.repeat(64);
	const base = runningContainer(id);
	const display = {
		...base,
		Config: { ...base.Config, ExposedPorts: { '5904/tcp': {} } },
		NetworkSettings: { Networks: { bridge: { IPAddress: '172.20.0.2' } } }
	};
	const permissions = brain.vnc.displayGrantPermissions;
	assert.deepEqual(permissions(base), {});
	assert.deepEqual(permissions({ ...display, HostConfig: { NetworkMode: 'host' } }), {});
	assert.deepEqual(
		permissions({
			...display,
			Config: { ...display.Config, Labels: { 'devharbour.artifact.role': 'draft' } }
		}),
		{}
	);
	assert.deepEqual(permissions({ ...display, NetworkSettings: {} }), {});
	brain.state.resetBrainStateForTesting(fakeDocker(new Map([[id, display]])));
	const grant = brain.access.createGrant(
		{
			containerId: id,
			containerName: 'sample-display',
			kind: 'service',
			startedAt: display.State.StartedAt,
			user: 'node',
			userSource: 'container',
			exposure: [],
			...permissions(display)
		},
		60
	);
	try {
		const listed = await callWithWork(brain, 'list_targets', {});
		const [target] = listed.structuredContent.targets;
		assert.equal(target.target_id, grant.id);
		assert.equal(target.screenshot_allowed, true);
		assert.equal(target.input_allowed, true);
	} finally {
		brain.access.revokeGrant(grant.id, 'Test cleanup');
	}
});

test('display input requires its own permission on top of screenshots', async () => {
	const ids = ['4', '5', '6'].map((digit) => digit.repeat(64));
	const infos = new Map(ids.map((id) => [id, runningContainer(id)]));
	brain.state.resetBrainStateForTesting(fakeDocker(infos));
	/** A display service grant with the given permissions. */
	const display = (id, permissions) =>
		brain.access.createGrant(
			{
				containerId: id,
				containerName: 'sample-display',
				kind: 'service',
				startedAt: infos.get(id).State.StartedAt,
				user: 'node',
				userSource: 'container',
				exposure: [],
				...permissions
			},
			60
		);
	const viewOnly = display(ids[0], { allowScreenshot: true });
	const inputOnly = display(ids[1], { allowInput: true });
	const both = display(ids[2], { allowScreenshot: true, allowInput: true });
	const actions = [{ type: 'click', x: 1, y: 1 }];
	try {
		assert.equal(brain.access.grantView(inputOnly).allowInput, undefined);
		assert.equal(brain.access.grantView(both).allowInput, true);
		const listed = await callWithWork(brain, 'list_targets', {});
		const flags = Object.fromEntries(
			listed.structuredContent.targets.map((t) => [t.target_id, t.input_allowed === true])
		);
		assert.deepEqual(flags, { [viewOnly.id]: false, [inputOnly.id]: false, [both.id]: true });
		const refused = await callWithWork(brain, 'interact_display', {
			target_id: viewOnly.id,
			actions
		});
		assert.equal(refused.isError, true);
		assert.match(refused.content[0].text, /did not allow display input/);
		const noScreenshot = await callWithWork(brain, 'interact_display', {
			target_id: inputOnly.id,
			actions
		});
		assert.match(noScreenshot.content[0].text, /did not allow screenshots/);
		const invalid = await callWithWork(brain, 'interact_display', {
			target_id: both.id,
			actions: [{ type: 'click', x: -1, y: 0 }]
		});
		assert.match(invalid.content[0].text, /x must be an integer/);
		const unknown = await callWithWork(brain, 'capture_screenshot', {
			target_id: both.id,
			actions
		});
		assert.match(unknown.content[0].text, /Unknown arguments: actions/);
		brain.access.revokeGrant(both.id, 'Test revocation');
		const ended = await callWithWork(brain, 'interact_display', { target_id: both.id, actions });
		assert.match(ended.content[0].text, /Unknown or expired/);
	} finally {
		for (const grant of [viewOnly, inputOnly, both])
			brain.access.revokeGrant(grant.id, 'Test cleanup');
	}
});

test('capture during drag is refused before target lookup unless the last action is a drag', async () => {
	const reply = await callWithWork(brain, 'interact_display', {
		target_id: 'missing',
		actions: [
			{ type: 'drag', x: 0, y: 0, to_x: 2, to_y: 2 },
			{ type: 'wait', ms: 1 }
		],
		capture_while_dragging: true
	});
	assert.equal(reply.isError, true);
	assert.match(reply.content[0].text, /requires a final drag action/);
});

test('screenshots require explicit permission for the current container run', async () => {
	const id = '1'.repeat(64);
	const info = runningContainer(id);
	brain.state.resetBrainStateForTesting(fakeDocker(new Map([[id, info]])));
	const grant = brain.access.createGrant(
		{
			containerId: id,
			containerName: 'sample-display',
			kind: 'service',
			startedAt: info.State.StartedAt,
			user: 'node',
			userSource: 'container',
			exposure: []
		},
		60
	);
	try {
		const args = { target_id: grant.id };
		const noPermission = await callWithWork(brain, 'capture_screenshot', args);
		assert.equal(noPermission.isError, true);
		assert.match(noPermission.content[0].text, /did not allow screenshots/);
		brain.access.revokeGrant(grant.id, 'Test revocation');
		const ended = await callWithWork(brain, 'capture_screenshot', args);
		assert.equal(ended.isError, true);
		assert.match(ended.content[0].text, /Unknown or expired/);
	} finally {
		brain.access.revokeGrant(grant.id, 'Test cleanup');
	}
});

test('work IDs separate same-named chats without relying on the transport', async () => {
	const send = (name, args) =>
		brain.mcp.handleMcpMessage(request('tools/call', { name, arguments: args }));
	const register = (agent, goal) =>
		send('set_session', { agent, goal, session_name: 'Same title' });
	const first = (await register('ClickUp Brain', 'First goal')).result.structuredContent.work_id;
	const second = (await register('OpenCode', 'Second goal')).result.structuredContent.work_id;
	assert.notEqual(first, second);
	await send('list_targets', { work_id: first });
	await send('list_targets', { work_id: second, goal: 'Find the workspace.' });
	const [a, b] = brain.state.brainState.audit.slice(-2);
	assert.equal(a.outcome, 'ok');
	assert.equal(a.goal, undefined);
	assert.equal(a.work.goal, 'First goal');
	assert.equal(b.work.agent, 'OpenCode');
	assert.equal(b.goal, 'Find the workspace.');
	const update = await send('set_session', {
		work_id: first,
		agent: 'ClickUp Brain',
		goal: 'Updated goal'
	});
	assert.equal(update.result.structuredContent.work_id, first);
	assert.equal(a.work.goal, 'First goal');
	assert.equal(brain.state.brainState.audit.at(-1).work.goal, 'Updated goal');
});

test('acting tools require both a call goal and a registered overall goal', async () => {
	const { callTool } = brain.tools;
	const noGoal = await callTool('open_shell', { target_id: 'unknown' });
	assert.match(noGoal.content[0].text, /goal is required/);
	const noWork = await callTool('open_shell', {
		target_id: 'unknown',
		goal: 'Open the build shell.'
	});
	assert.match(noWork.content[0].text, /set_session/);
	const read = await callTool('list_targets', {});
	assert.equal(read.isError, undefined);
	assert.equal(brain.state.brainState.audit.at(-1).work, undefined);
});

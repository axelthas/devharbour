/** Exercise the real Brimi bridge with OpenCode 2.4.4 request and response shapes. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_ROOT } from '$lib/server/agentSessions';
import { artifactTurn } from '$lib/server/artifacts/editorSession';
import { openDraftAccess } from '$lib/server/artifacts/agentTools';
import { findWebApp } from '$lib/server/artifacts/webapps';
import { pageLibrary } from '$lib/server/artifacts/pages';
import { GET, POST } from './+server';

const fetchChat = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/aiRuntime', () => ({ fetchAiChat: fetchChat }));
vi.mock('$lib/server/artifacts/agentTools', () => ({ openDraftAccess: vi.fn() }));
vi.mock('$lib/server/artifacts/webapps', () => ({ findWebApp: vi.fn() }));
vi.mock('$lib/server/artifacts/pages', () => ({ pageLibrary: { list: vi.fn() } }));
vi.mock('$lib/server/artifacts/ownership', () => ({ artifactEditable: () => true }));
vi.mock('$lib/server/brain/executions', () => ({ stopExecution: vi.fn() }));

const session = 'ses_fixture';
const base = `/api/session/${session}`;
const artifact = 'a'.repeat(64);
const typed = 'Keep my exact text 🐧\n\n<devharbour-turn-context>\nThis is part of my message.';
const legacy = {
	id: 'msg_legacy',
	type: 'user',
	text: 'Old message',
	files: [{ name: 'devharbour-works-in.txt' }]
};

type Prompt = { id: string; text: string; metadata: { devharbourContextOffset: number } };

/** Stub OpenCode with the prompt, inbox, message, and event shapes that the bridge consumes. */
function mockSession(details: Record<string, unknown>) {
	const prompts: Prompt[] = [];
	const pending = () => ({ type: 'user', id: prompts.at(-1)?.id, payload: prompts.at(-1) });
	fetchChat.mockImplementation(async (path: string, init?: RequestInit) => {
		if (path === base)
			return Response.json({
				data: {
					id: session,
					location: { directory: `${AGENT_ROOT}/fixture` },
					metadata: { devharbour: { agent: true, ...details } }
				}
			});
		if (path === `${base}/prompt` && typeof init?.body === 'string') {
			prompts.push(JSON.parse(init.body));
			return Response.json({ data: pending() });
		}
		if (path.startsWith(`${base}/message?`))
			return Response.json({ data: [{ type: 'user', ...prompts[0] }, legacy] });
		if (path === `${base}/inbox`) return Response.json({ data: [pending()] });
		if (path.startsWith('/api/event?'))
			return new Response(
				`data: ${JSON.stringify({ type: 'session.inbox.enqueued', data: { sessionID: session, item: pending() } })}\n\n`
			);
		return Response.json({ data: [] });
	});
	return prompts;
}

/** Post one operator message to the Brimi bridge. */
async function sendPrompt(id = 'msg_fixture') {
	const request = new Request('http://localhost/api/ai/chat', {
		method: 'POST',
		body: JSON.stringify({ action: 'prompt', session, id, text: typed })
	});
	return POST({ request } as Parameters<typeof POST>[0]);
}

/** Load the snapshot or event stream for the fixture session. */
async function load(action: string) {
	const url = new URL(`http://localhost/api/ai/chat?action=${action}&session=${session}`);
	return GET({ url, request: new Request(url) } as Parameters<typeof GET>[0]);
}

beforeEach(() => vi.resetAllMocks());

describe('Brimi turn context', () => {
	it('sends fresh Works in and tool choices as text, without a file attachment', async () => {
		const details = { worksIn: ['first'], tools: { devharbour: 'off' } };
		const prompts = mockSession(details);
		await sendPrompt();
		details.worksIn = ['second'];
		await sendPrompt('msg_followup');
		expect(prompts[0]).toMatchObject({
			id: 'msg_fixture',
			metadata: { devharbourContextOffset: typed.length }
		});
		expect(prompts[0]).not.toHaveProperty('files');
		expect(prompts[0].text).toContain('Work only in these containers: first.');
		expect(prompts[1].text).toContain('Work only in these containers: second.');
		expect(prompts[1].text).not.toContain('containers: first.');
		expect(prompts[1].text).toContain('DevHarbour MCP (containers): off.');
	});

	it.each(['page', 'webapp'] as const)(
		'sends scoped %s instructions and a distinct token per turn',
		async (kind) => {
			const editor = {
				id: artifact,
				kind,
				...(kind === 'webapp' ? { branch: 'working-copy' } : {})
			};
			vi.mocked(pageLibrary.list).mockResolvedValue([{ id: artifact }] as Awaited<
				ReturnType<typeof pageLibrary.list>
			>);
			vi.mocked(findWebApp).mockResolvedValue({ id: artifact } as Awaited<
				ReturnType<typeof findWebApp>
			>);
			vi.mocked(openDraftAccess).mockResolvedValue({ target_id: 'fixture-target' } as Awaited<
				ReturnType<typeof openDraftAccess>
			>);
			const prompts = mockSession({ artifactEditor: editor });
			await sendPrompt();
			await sendPrompt('msg_followup');
			const turns = prompts.map(
				(prompt) => prompt.text.match(/Use turn ([a-f0-9-]+) on each call/)?.[1]
			);
			expect(turns[0]).toBeDefined();
			expect(turns[1]).toBeDefined();
			expect(turns[0]).not.toBe(turns[1]);
			expect(artifactTurn(turns[0])).toMatchObject({
				editor,
				session,
				grant: kind === 'webapp' ? 'fixture-target' : undefined
			});
			expect(prompts[0].text).toContain(
				kind === 'page' ? 'Use stage_page' : 'working copy in /app'
			);
			expect(prompts[0].text).toContain('Do not commit, tag or publish.');
			expect(prompts[0]).not.toHaveProperty('files');
			if (kind === 'webapp')
				expect(openDraftAccess).toHaveBeenCalledWith(
					artifact,
					typed,
					true,
					undefined,
					'working-copy'
				);
			else expect(openDraftAccess).not.toHaveBeenCalled();
		}
	);

	it('shows only the exact operator text in the response, snapshot, inbox and live event', async () => {
		mockSession({});
		expect(await (await sendPrompt()).json()).toMatchObject({ data: { payload: { text: typed } } });
		const snapshot = await (await load('snapshot')).json();
		expect(snapshot.messages[0].text).toBe(typed);
		expect(snapshot.messages[1]).toEqual(legacy);
		expect(snapshot.inbox[0].payload.text).toBe(typed);
		const event = JSON.parse((await (await load('events')).text()).slice('data: '.length));
		expect(event.data.item.payload.text).toBe(typed);
		expect(JSON.stringify({ snapshot, event })).not.toContain('Current DevHarbour instructions');
	});
});

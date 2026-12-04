/** Exercise the native chat with OpenCode 2.4.4-shaped fixtures and a real dashboard UI. */
import { expect, test, type Page } from '@playwright/test';
import { loginTerminalTest } from './terminalFixtures';

interface ChatFixture {
	messages: Record<string, unknown>[];
	permissions: Record<string, unknown>[];
	busy: boolean;
	calls: Record<string, unknown>[];
	failPromptOnce: boolean;
}

/** Stub only OpenCode data and its event stream; keep dashboard authentication and UI real. */
async function setupChat(page: Page): Promise<ChatFixture> {
	const state: ChatFixture = {
		messages: [],
		permissions: [],
		busy: false,
		calls: [],
		failPromptOnce: false
	};
	await page.addInitScript(() => {
		class FakeEvents {
			onopen: (() => void) | null = null;
			onmessage: ((event: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			closed = false;
			constructor() {
				(window as unknown as { emitChat: (value: unknown) => void }).emitChat = (value) => {
					if (!this.closed) this.onmessage?.({ data: JSON.stringify(value) });
				};
				setTimeout(() => {
					if (!this.closed) this.onopen?.();
				}, 20);
			}
			close() {
				this.closed = true;
			}
		}
		Object.defineProperty(window, 'EventSource', { value: FakeEvents, configurable: true });
	});
	await loginTerminalTest(page);
	await page.route('**/api/ai/chat**', async (route) => {
		const request = route.request();
		const query = new URL(request.url()).searchParams;
		if (request.method() === 'GET') {
			const action = query.get('action');
			if (action === 'info') return route.fulfill({ json: { version: '2.4.4' } });
			if (action === 'models')
				return route.fulfill({
					json: { data: [{ id: 'model-a', providerID: 'example', name: 'Example model' }] }
				});
			if (action === 'sessions')
				return route.fulfill({
					json: { data: [{ id: 'ses_fixture', title: 'Example conversation' }] }
				});
			if (action === 'snapshot')
				return route.fulfill({
					json: {
						messages: [...state.messages].reverse(),
						permissions: state.permissions,
						inbox: [],
						busy: state.busy,
						info: { id: 'ses_fixture' }
					}
				});
			if (action === 'folders')
				return route.fulfill({
					json: {
						path: query.get('path'),
						parent: null,
						children: [{ name: 'project', path: `${query.get('path')}/project` }]
					}
				});
		}
		const body = request.postDataJSON();
		state.calls.push(body);
		if (body.action === 'create') return route.fulfill({ json: { data: { id: 'ses_fixture' } } });
		if (body.action === 'prompt') {
			if (state.failPromptOnce) {
				state.failPromptOnce = false;
				return route.fulfill({ status: 502, json: { message: 'Fixture lost response.' } });
			}
			state.busy = true;
			state.messages.push({ id: body.id, type: 'user', text: body.text });
		}
		if (body.action === 'interrupt') state.busy = false;
		if (body.action === 'permission') state.permissions = [];
		return route.fulfill({ json: {} });
	});
	await page.getByRole('link', { name: 'Agent' }).click();
	await expect(page.getByText('OpenCode 2.4.4')).toBeVisible();
	return state;
}

/** Deliver one fixture event through the current session's live-event connection. */
async function emit(page: Page, type: string, data: Record<string, unknown>) {
	await page.evaluate(
		({ type, data }) =>
			(window as unknown as { emitChat: (value: unknown) => void }).emitChat({
				type,
				data: { sessionID: 'ses_fixture', ...data }
			}),
		{ type, data }
	);
}

test('creates a session, retries a prompt without duplication, streams text, handles permissions and stops', async ({
	page
}) => {
	const state = await setupChat(page);
	await page.getByRole('button', { name: 'New chat' }).click();
	await expect(page.getByLabel('Message OpenCode')).toBeVisible();
	await page.getByLabel('Model').selectOption({ label: 'example / Example model' });
	await expect
		.poll(() => state.calls.find((entry) => entry.action === 'model')?.model)
		.toEqual({
			id: 'model-a',
			providerID: 'example'
		});
	state.failPromptOnce = true;
	await page.getByLabel('Message OpenCode').fill('Inspect this folder');
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('Fixture lost response.');
	await expect(page.getByLabel('Message OpenCode')).toHaveValue('Inspect this folder');
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
	const prompts = state.calls.filter((entry) => entry.action === 'prompt');
	expect(prompts).toHaveLength(2);
	expect(prompts[0].id).toEqual(prompts[1].id);
	await emit(page, 'session.text.started', { assistantMessageID: 'msg_reply', ordinal: 0 });
	await emit(page, 'session.text.delta', {
		assistantMessageID: 'msg_reply',
		ordinal: 0,
		delta: 'Hello **world**'
	});
	await expect(page.getByLabel('OpenCode response')).toContainText('Hello world');
	const permission = {
		id: 'per_fixture',
		sessionID: 'ses_fixture',
		action: 'shell',
		resources: ['rm -i file'],
		save: ['rm *'],
		metadata: { command: 'rm -i file' }
	};
	state.permissions = [permission];
	await emit(page, 'permission.asked', permission);
	const card = page.getByRole('region', { name: 'Permission request' });
	await expect(card).toContainText('rm -i file');
	await card.getByRole('button', { name: 'Allow once' }).click();
	expect(state.calls.find((entry) => entry.action === 'permission')).toMatchObject({
		decision: 'once',
		permission: 'per_fixture'
	});
	await page.getByRole('button', { name: 'Stop' }).click();
	expect(state.calls.some((entry) => entry.action === 'interrupt')).toBe(true);
});

test('resumes a session, sanitizes model output, and browses folders', async ({ page }) => {
	const state = await setupChat(page);
	state.messages = [
		{
			id: 'msg_old',
			type: 'assistant',
			content: [
				{
					type: 'text',
					text: '## Safe\n\n<script>window.chatXss = true</script>[bad](javascript:alert(1)) ![image](https://example.test/pixel.png)'
				}
			]
		}
	];
	await page.getByLabel('Chat session').selectOption('ses_fixture');
	await expect(page.getByLabel('OpenCode response')).toContainText('Safe');
	await expect(page.locator('script', { hasText: 'chatXss' })).toHaveCount(0);
	await expect(page.getByLabel('OpenCode response').locator('img')).toHaveCount(0);
	await expect(page.getByLabel('OpenCode response').locator('a[href^="javascript:"]')).toHaveCount(
		0
	);
	await page.getByTitle('Choose workspace folder').click();
	await page.getByRole('button', { name: 'project', exact: true }).click();
	await page.getByRole('button', { name: 'Use folder' }).click();
	await expect(page.getByTitle('Choose workspace folder')).toContainText('/project');
	await expect(page.getByLabel('Message OpenCode')).toHaveCount(0);
});

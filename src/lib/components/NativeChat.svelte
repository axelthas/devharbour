<!-- Native OpenCode 2.4.4 chat. All requests go to the authenticated dashboard bridge. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { ArrowUp, Folder, FolderOpen, Plus, Square, RefreshCw } from 'lucide-svelte';
	import RequestError from './RequestError.svelte';
	import ChatMessage from './ChatMessage.svelte';
	import type {
		ChatEvent,
		ChatInbox,
		ChatMessage as Message,
		ChatModel,
		ChatPart,
		ChatPermission,
		ChatSession,
		ChatSnapshot
	} from '$lib/chatTypes';

	interface Props {
		workspaceRoot: string;
		visible: boolean;
	}
	let { workspaceRoot, visible }: Props = $props();
	let path = $state('');
	let sessions = $state<ChatSession[]>([]);
	let session = $state('');
	let messages = $state<Message[]>([]);
	let inbox = $state<ChatInbox[]>([]);
	let permissions = $state<ChatPermission[]>([]);
	let models = $state<ChatModel[]>([]);
	let selectedModel = $state('');
	let version = $state('');
	let busy = $state(false);
	let working = $state(false);
	let loading = $state(false);
	let errorText = $state('');
	let draft = $state('');
	let connection = $state<'none' | 'connecting' | 'live' | 'reconnecting'>('none');
	let folders = $state<{
		path: string;
		parent: string | null;
		children: { name: string; path: string }[];
	}>();
	let browsing = $state(false);
	let feed = $state<HTMLDivElement>();
	let nearBottom = true;
	let source: EventSource | undefined;
	let refreshTimer: ReturnType<typeof setTimeout> | undefined;
	let epoch = 0;
	let eventRevision = 0;
	let snapshotSerial = 0;
	let disposed = false;
	let pendingPrompt: { key: string; id: string } | undefined;

	/** Read a chat action without caching and return the JSON value. */
	async function get<T>(action: string, extra: Record<string, string> = {}): Promise<T> {
		const query = new URLSearchParams({ action, path, ...extra });
		const response = await fetch(`/api/ai/chat?${query}`, { cache: 'no-store' });
		if (!response.ok)
			throw new Error(
				(await response.json().catch(() => ({}))).message ?? 'Cannot reach OpenCode.'
			);
		return (await response.json()) as T;
	}
	/** Perform one explicit mutation on the currently selected session. */
	async function post<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
		const response = await fetch('/api/ai/chat', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action, path, session, ...body })
		});
		if (!response.ok)
			throw new Error(
				(await response.json().catch(() => ({}))).message ?? 'OpenCode request failed.'
			);
		return (await response.json()) as T;
	}
	/** Make async failures visible through the shared dismissible error system. */
	function failed(cause: unknown) {
		errorText = cause instanceof Error ? cause.message : 'OpenCode request failed.';
	}
	/** A model picker value with no ambiguity between provider and model IDs. */
	function modelKey(model: { providerID: string; id: string }) {
		return JSON.stringify([model.providerID, model.id]);
	}
	/** Update the visible sessions without changing the selected one. */
	async function loadSessions(currentEpoch: number) {
		const result = await get<{ data: ChatSession[] }>('sessions');
		if (!disposed && currentEpoch === epoch) sessions = result.data;
	}
	/** Load workspace metadata; ignore replies from an earlier folder selection. */
	async function selectDirectory(next: string) {
		const currentEpoch = ++epoch;
		source?.close();
		source = undefined;
		clearTimeout(refreshTimer);
		path = next;
		session = '';
		messages = [];
		permissions = [];
		inbox = [];
		sessions = [];
		models = [];
		connection = 'none';
		errorText = '';
		loading = true;
		try {
			const [list, modelList, info] = await Promise.all([
				get<{ data: ChatSession[] }>('sessions'),
				get<{ data: ChatModel[] }>('models'),
				get<{ version: string }>('info')
			]);
			if (disposed || currentEpoch !== epoch) return;
			sessions = list.data;
			models = modelList.data;
			version = info.version;
		} catch (cause) {
			if (!disposed && currentEpoch === epoch) failed(cause);
		} finally {
			if (!disposed && currentEpoch === epoch) loading = false;
		}
	}
	/** Load a canonical snapshot. Ignore a response overtaken by live events or newer requests. */
	async function refreshSnapshot(currentEpoch = epoch) {
		if (!session) return;
		const requested = session;
		const revision = eventRevision;
		const serial = ++snapshotSerial;
		try {
			const result = await get<ChatSnapshot>('snapshot', { session: requested });
			if (disposed || currentEpoch !== epoch || requested !== session || serial !== snapshotSerial)
				return;
			if (revision !== eventRevision) {
				scheduleSnapshot();
				return;
			}
			messages = [...(result.messages ?? [])].reverse();
			inbox = result.inbox ?? [];
			permissions = result.permissions ?? [];
			busy = result.busy;
			selectedModel = result.info.model ? modelKey(result.info.model) : '';
		} catch (cause) {
			if (!disposed && currentEpoch === epoch && requested === session) failed(cause);
		}
	}
	/** Refresh after bursts of events; text deltas remain immediate and do not poll per token. */
	function scheduleSnapshot() {
		clearTimeout(refreshTimer);
		refreshTimer = setTimeout(() => void refreshSnapshot(), 350);
	}
	/** Insert or update an assistant part from the live v2 event stream. */
	function updatePart(messageID: string, update: (parts: ChatPart[]) => void) {
		let message = messages.find((item) => item.id === messageID);
		if (!message) {
			messages = [...messages, { id: messageID, type: 'assistant', content: [] }];
			message = messages[messages.length - 1];
		}
		message.content ??= [];
		update(message.content);
	}
	/** Apply live deltas and permission requests, then reconcile durable events with snapshots. */
	function onEvent(event: ChatEvent) {
		const data = event.data ?? {};
		if (data.sessionID !== session) return;
		eventRevision++;
		const kind = event.type;
		if (kind === 'session.execution.started') busy = true;
		if (
			[
				'session.execution.succeeded',
				'session.execution.failed',
				'session.execution.interrupted'
			].includes(kind)
		)
			busy = false;
		if (kind === 'permission.asked')
			permissions = [
				...permissions.filter((item) => item.id !== data.id),
				data as unknown as ChatPermission
			];
		if (kind === 'permission.replied')
			permissions = permissions.filter((item) => item.id !== data.requestID);
		if (
			typeof data.assistantMessageID === 'string' &&
			typeof data.ordinal === 'number' &&
			Number.isInteger(data.ordinal) &&
			data.ordinal >= 0 &&
			data.ordinal < 10000
		) {
			const partType = kind.startsWith('session.text.')
				? 'text'
				: kind.startsWith('session.reasoning.')
					? 'reasoning'
					: '';
			if (partType)
				updatePart(data.assistantMessageID, (parts) => {
					const index = data.ordinal as number;
					while (parts.length <= index) parts.push({ type: 'unknown' });
					if (parts[index].type !== partType) parts[index] = { type: partType, text: '' };
					if (kind.endsWith('.delta') && typeof data.delta === 'string')
						parts[index].text = (parts[index].text ?? '') + data.delta;
					if (kind.endsWith('.ended') && typeof data.text === 'string')
						parts[index].text = data.text;
				});
		}
		if (
			kind.startsWith('session.tool.') &&
			typeof data.assistantMessageID === 'string' &&
			typeof data.id === 'string'
		) {
			updatePart(data.assistantMessageID, (parts) => {
				let part = parts.find((item) => item.type === 'tool' && item.id === data.id);
				if (!part) {
					part = {
						type: 'tool',
						id: data.id as string,
						name: typeof data.name === 'string' ? data.name : 'Tool',
						state: { status: 'starting' }
					};
					parts.push(part);
				}
				if (kind === 'session.tool.called') part.state = { status: 'running', input: data.input };
				if (kind === 'session.tool.progress')
					part.state = { ...part.state, status: 'running', metadata: data.metadata };
				if (kind === 'session.tool.success')
					part.state = { ...part.state, status: 'completed', content: data.content };
				if (kind === 'session.tool.failed')
					part.state = {
						...part.state,
						status: 'error',
						error: data.error as { message?: string }
					};
			});
		}
		if (!kind.endsWith('.delta')) scheduleSnapshot();
	}
	/** Open a selected session. EventSource reconnects and reloads the snapshot after a disconnect. */
	function selectSession(id: string) {
		const currentEpoch = ++epoch;
		source?.close();
		clearTimeout(refreshTimer);
		session = id;
		messages = [];
		inbox = [];
		permissions = [];
		busy = false;
		errorText = '';
		connection = 'connecting';
		const query = new URLSearchParams({ action: 'events', path, session: id });
		const stream = (source = new EventSource(`/api/ai/chat?${query}`));
		stream.onopen = () => {
			if (currentEpoch === epoch) {
				connection = 'live';
				void refreshSnapshot(currentEpoch);
			}
		};
		stream.onerror = () => {
			if (currentEpoch === epoch) connection = 'reconnecting';
		};
		stream.onmessage = (message) => {
			if (currentEpoch !== epoch) return;
			try {
				onEvent(JSON.parse(message.data) as ChatEvent);
			} catch {
				/* Ignore malformed events. */
			}
		};
		void refreshSnapshot(currentEpoch);
	}
	/** Start a new conversation in the selected directory, without sending a prompt. */
	async function createSession() {
		if (working) return;
		const currentEpoch = epoch;
		working = true;
		errorText = '';
		try {
			const result = await post<{ data: ChatSession }>('create');
			if (currentEpoch !== epoch || disposed) return;
			await loadSessions(currentEpoch);
			selectSession(result.data.id);
		} catch (cause) {
			if (currentEpoch === epoch) failed(cause);
		} finally {
			working = false;
		}
	}
	/** Queue a prompt exactly once per click; keep the draft when the request fails. */
	async function send() {
		if (!session || !draft.trim() || working || busy) return;
		const text = draft;
		const key = JSON.stringify([path, session, text]);
		if (pendingPrompt?.key !== key)
			pendingPrompt = { key, id: `msg_${crypto.randomUUID().replaceAll('-', '')}` };
		const currentEpoch = epoch;
		working = true;
		errorText = '';
		try {
			await post('prompt', { text, id: pendingPrompt.id });
			pendingPrompt = undefined;
			if (currentEpoch !== epoch || disposed) return;
			if (draft === text) draft = '';
			busy = true;
			scheduleSnapshot();
		} catch (cause) {
			if (currentEpoch === epoch) failed(cause);
		} finally {
			working = false;
		}
	}
	/** Interrupt the current run; a browser disconnect never interrupts a run. */
	async function stop() {
		if (working) return;
		working = true;
		try {
			await post('interrupt');
			scheduleSnapshot();
		} catch (cause) {
			failed(cause);
		} finally {
			working = false;
		}
	}
	/** Reply to one OpenCode permission request. The server still owns the policy. */
	async function reply(permission: ChatPermission, decision: 'once' | 'always' | 'reject') {
		if (working) return;
		working = true;
		try {
			await post('permission', { permission: permission.id, decision });
			permissions = permissions.filter((item) => item.id !== permission.id);
			scheduleSnapshot();
		} catch (cause) {
			failed(cause);
		} finally {
			working = false;
		}
	}
	/** Ask OpenCode to switch this session's model; never send provider secrets. */
	async function changeModel(event: Event) {
		const key = (event.currentTarget as HTMLSelectElement).value;
		const model = models.find((item) => modelKey(item) === key);
		if (!model || !session || working) return;
		working = true;
		try {
			await post('model', { model: { id: model.id, providerID: model.providerID } });
			selectedModel = key;
			scheduleSnapshot();
		} catch (cause) {
			failed(cause);
			scheduleSnapshot();
		} finally {
			working = false;
		}
	}
	/** Browse one directory without changing the active session until Use folder is chosen. */
	async function browse(target: string) {
		try {
			folders = await get('folders', { path: target });
			browsing = true;
		} catch (cause) {
			failed(cause);
		}
	}
	/** Keep the feed pinned only if the operator was already reading the newest content. */
	function watchScroll() {
		if (feed) nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 96;
	}
	$effect(() => {
		// Read nested content so streaming deltas also trigger pinned autoscroll.
		void JSON.stringify([messages, inbox, permissions]);
		if (visible && nearBottom)
			void tick().then(() => {
				if (feed && nearBottom) feed.scrollTop = feed.scrollHeight;
			});
	});
	onMount(() => {
		void selectDirectory(workspaceRoot);
		return () => {
			disposed = true;
			epoch++;
			source?.close();
			clearTimeout(refreshTimer);
		};
	});
</script>

<div class="flex h-full min-h-0 flex-col">
	<div
		class="flex flex-wrap items-center gap-2 border-b border-[#d8dee9] px-4 py-2 dark:border-[#434c5e]"
	>
		<button
			type="button"
			class="control max-w-[22rem] truncate"
			onclick={() => browse(path)}
			title="Choose workspace folder"
			><Folder size={15} /> <span class="truncate">{path}</span></button
		>
		<select
			class="control min-w-36 flex-1"
			aria-label="Chat session"
			value={session}
			onchange={(event) => {
				const id = event.currentTarget.value;
				if (id) selectSession(id);
			}}
			disabled={loading}
		>
			<option value="">Select a session</option>
			{#each sessions as item (item.id)}<option value={item.id}
					>{item.title || 'New conversation'}</option
				>{/each}
		</select>
		<button type="button" class="control" onclick={createSession} disabled={working || loading}
			><Plus size={15} /> New chat</button
		>
		{#if version}<span class="text-xs opacity-60">OpenCode {version}</span>{/if}
	</div>
	{#if browsing && folders}
		<section
			class="border-b border-[#d8dee9] p-4 dark:border-[#434c5e]"
			aria-label="Choose workspace folder"
		>
			<p class="mb-2 text-sm font-semibold break-all">{folders.path}</p>
			<div class="flex max-h-40 flex-wrap gap-1 overflow-auto">
				{#if folders.parent}<button
						type="button"
						class="control"
						onclick={() => browse(folders!.parent!)}>..</button
					>{/if}
				{#each folders.children as child (child.path)}<button
						type="button"
						class="control"
						onclick={() => browse(child.path)}><FolderOpen size={14} />{child.name}</button
					>{/each}
			</div>
			<div class="mt-3 flex gap-2">
				<button
					type="button"
					class="primary"
					onclick={() => {
						const chosen = folders!.path;
						browsing = false;
						void selectDirectory(chosen);
					}}>Use folder</button
				><button type="button" class="control" onclick={() => (browsing = false)}>Cancel</button>
			</div>
		</section>
	{/if}
	<div class="px-4">
		<RequestError
			message={errorText}
			source="Agent chat"
			onRetry={() => (session ? refreshSnapshot() : selectDirectory(path))}
		/>
	</div>
	{#if version && !/^2\.(?:[5-9]|[1-9]\d)\.|^2\.4\.(?:[4-9]|[1-9]\d)/.test(version)}<p
			class="mx-4 mt-2 rounded-lg bg-[#ebcb8b33] p-3 text-sm"
		>
			This installation runs OpenCode {version}. Native chat requires 2.4.4 or later. Update the
			persisted OpenCode executable before using chat.
		</p>{/if}
	{#if !session}
		<div class="grid min-h-0 flex-1 place-items-center p-6 text-center">
			<div class="max-w-md space-y-3">
				<p class="text-lg font-semibold">OpenCode chat</p>
				<p class="text-sm opacity-70">
					{loading
						? 'Connecting to OpenCode…'
						: 'Choose a conversation or start a new one in this workspace.'}
				</p>
				<p class="text-xs opacity-60">
					OpenCode can access this container's files and Docker. Permission prompts follow your
					OpenCode configuration.
				</p>
			</div>
		</div>
	{:else}
		<div class="min-h-0 flex-1 overflow-auto" bind:this={feed} onscroll={watchScroll}>
			<div class="mx-auto flex max-w-4xl flex-col gap-5 px-5 py-6">
				{#if messages.length >= 100}<p class="text-center text-xs opacity-60">
						Showing the latest 100 messages. Open the TUI for older messages.
					</p>{/if}
				{#each messages as message (message.id)}<ChatMessage {message} />{/each}
				{#each inbox as item (item.id)}{#if item.type === 'user' && item.payload?.text}<article
							class="ml-auto max-w-[85%] rounded-2xl bg-[#d8dee9] px-4 py-3 text-sm dark:bg-[#434c5e]"
						>
							<p class="break-words whitespace-pre-wrap">{item.payload.text}</p>
							<span class="text-xs opacity-60">Queued</span>
						</article>{/if}{/each}
				{#each permissions as permission (permission.id)}
					<section
						class="rounded-xl border border-[#d08770] bg-[#d087701a] p-4"
						aria-label="Permission request"
					>
						<p class="font-semibold">Permission requested: {permission.action}</p>
						{#if permission.message}<p class="mt-1 text-sm">{permission.message}</p>{/if}
						{#if permission.metadata && Object.keys(permission.metadata).length}
							<details class="mt-2 text-xs">
								<summary class="cursor-pointer">Request details</summary>
								<pre
									class="mt-1 max-h-48 overflow-auto break-all whitespace-pre-wrap">{JSON.stringify(
										permission.metadata,
										null,
										2
									)}</pre>
							</details>
						{/if}
						{#each permission.resources ?? [] as resource, resourceIndex (resourceIndex)}<pre
								class="mt-2 overflow-auto text-xs break-all whitespace-pre-wrap">{resource}</pre>{/each}
						<div class="mt-3 flex flex-wrap gap-2">
							<button
								type="button"
								class="primary"
								disabled={working}
								onclick={() => reply(permission, 'once')}>Allow once</button
							>{#if permission.save?.length && permission.metadata?.required !== true}<button
									type="button"
									class="control"
									disabled={working}
									onclick={() => reply(permission, 'always')}>Always allow</button
								>{/if}<button
								type="button"
								class="control"
								disabled={working}
								onclick={() => reply(permission, 'reject')}>Deny</button
							>
						</div>
					</section>
				{/each}
				{#if busy}<p role="status" class="text-xs opacity-60">OpenCode is working…</p>{/if}
			</div>
		</div>
		<div class="mx-auto w-full max-w-4xl px-4 pb-4">
			<div class="mb-2 flex items-center justify-between gap-2 text-xs opacity-70">
				<span
					>{connection === 'live'
						? 'Live'
						: connection === 'reconnecting'
							? 'Reconnecting…'
							: 'Connecting…'}</span
				><button type="button" class="flex items-center gap-1" onclick={() => refreshSnapshot()}
					><RefreshCw size={12} /> Refresh</button
				>
			</div>
			<form
				class="rounded-xl border border-[#d8dee9] bg-white p-3 shadow-sm dark:border-[#4c566a] dark:bg-[#3b4252]"
				onsubmit={(event) => {
					event.preventDefault();
					void send();
				}}
			>
				<textarea
					bind:value={draft}
					aria-label="Message OpenCode"
					placeholder="Ask OpenCode to work on this folder…"
					class="min-h-20 w-full resize-y bg-transparent text-sm outline-none"
					maxlength="32000"
					onkeydown={(event) => {
						if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
							event.preventDefault();
							void send();
						}
					}}
				></textarea>
				<div class="mt-2 flex items-center justify-between gap-2">
					<select
						class="control max-w-[70%] min-w-0"
						aria-label="Model"
						value={selectedModel}
						onchange={changeModel}
						disabled={working || !models.length}
						><option value="">{models.length ? 'Default model' : 'No models available'}</option
						>{#each models as model (modelKey(model))}<option value={modelKey(model)}
								>{model.providerID} / {model.name}</option
							>{/each}</select
					>
					<div class="flex items-center gap-2">
						<span class="hidden text-xs opacity-50 sm:inline">Ctrl/⌘ + Enter</span>{#if busy}<button
								type="button"
								class="control"
								disabled={working}
								onclick={stop}><Square size={14} /> Stop</button
							>{:else}<button type="submit" class="primary" disabled={working || !draft.trim()}
								><ArrowUp size={15} /> Send</button
							>{/if}
					</div>
				</div>
			</form>
		</div>
	{/if}
</div>

<style>
	.control,
	.primary {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		border: 1px solid #4c566a55;
		border-radius: 0.5rem;
		padding: 0.4rem 0.65rem;
		background: transparent;
		font-size: 0.8rem;
	}
	.control:hover {
		background: #88c0d026;
	}
	.primary {
		background: #5e81ac;
		border-color: #5e81ac;
		color: #fff;
		font-weight: 600;
	}
	.primary:hover {
		background: #81a1c1;
	}
	.control:disabled,
	.primary:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
</style>

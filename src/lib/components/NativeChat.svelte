<!--
	The conversation of one Agent session and its composer. With no session, the first send creates
	one from `spec` (Works in, model, agent) and then sends the prompt. All requests go to the
	authenticated dashboard bridge; the browser never talks to OpenCode directly.
-->
<script lang="ts" module>
	import type { AgentMode, AgentTools, ModelRef } from '$lib/chatTypes';
	/** Settings for the session that the first send creates. */
	export interface EditorChatStep {
		id: string;
		label: string;
		status: string;
	}
	export interface EditorChatProgress {
		busy: boolean;
		goal?: string;
		request?: string;
		steps: EditorChatStep[];
	}
	export interface AgentSpec {
		worksIn: string[];
		model?: ModelRef;
		agent: AgentMode;
		/** Tool access per source; the bridge turns it into session rules */
		tools: AgentTools;
	}
</script>

<script lang="ts">
	import { onMount, tick, untrack, type Snippet } from 'svelte';
	import { ArrowUp, Check, ShieldCheck, Square, Wrench, X } from 'lucide-svelte';
	import brimiIcon from '$lib/assets/brimi.svg';
	import RequestError from './RequestError.svelte';
	import ChatMessage from './ChatMessage.svelte';
	import AgentModelPicker from './AgentModelPicker.svelte';
	import AgentOpenWork from './AgentOpenWork.svelte';
	import AgentModeSwitch from './AgentModeSwitch.svelte';
	import AgentInspector from './AgentInspector.svelte';
	import AgentArtifact from './AgentArtifact.svelte';
	import MSheet from './mobile/MSheet.svelte';
	import { artifactOf, mergeTurns, TOOL_DEFAULTS } from '$lib/chatTypes';
	import type {
		ChatEvent,
		ChatInbox,
		ChatMessage as Message,
		ChatModel,
		ChatPart,
		ChatPermission,
		ChatSnapshot,
		AgentTools as Tools,
		ArtifactEntry
	} from '$lib/chatTypes';

	interface Props {
		session: string | null;
		visible: boolean;
		/** The phone layout keeps advanced settings in a sheet. */
		mobile?: boolean;
		spec: AgentSpec;
		placeholder: string;
		containerOf: (target: string) => { name: string; label: string } | undefined;
		onSpec: (patch: Partial<AgentSpec>) => void;
		onCreated: (id: string) => void;
		onChanged: () => void;
		/** Show the session panel (usage, tools, artifacts) beside the chat */
		inspecting?: boolean;
		/** Shown instead of the transcript before the first send; gets a draft setter */
		start?: Snippet<[(text: string) => void]>;
		draftWorksIn?: Snippet;
		artifactEditor?: { id: string; kind: 'page' | 'webapp'; branch?: string };
		onEditorProgress?: (progress: EditorChatProgress) => void;
	}
	let {
		session,
		visible,
		mobile = false,
		spec,
		placeholder,
		containerOf,
		onSpec,
		onCreated,
		onChanged,
		inspecting = $bindable(false),
		start,
		draftWorksIn,
		artifactEditor,
		onEditorProgress
	}: Props = $props();

	let messages = $state<Message[]>([]);
	let inbox = $state<ChatInbox[]>([]);
	let permissions = $state<ChatPermission[]>([]);
	let models = $state<ChatModel[]>([]);
	let defaultModel = $state<ModelRef>();
	let modelsLoading = $state(false);
	let policy = $state<'openwork' | 'all'>('all');
	let openwork = $state<{ available: boolean; connected: boolean }>();
	let openworkHidden = $state(false);
	/** Keep the panel after sign-in so it can confirm success until dismissed. */
	let openworkDone = $state(false);
	let info = $state<ChatSnapshot['info']>();
	let busy = $state(false);
	let working = $state(false);
	let errorText = $state('');
	let draft = $state('');
	let feed = $state<HTMLDivElement>();
	let nearBottom = true;
	let source: EventSource | undefined;
	let refreshTimer: ReturnType<typeof setTimeout> | undefined;
	let epoch = 0;
	let eventRevision = 0;
	let snapshotSerial = 0;
	let disposed = false;
	let pendingPrompt: { key: string; id: string } | undefined;
	let shown: string | null | undefined;
	let artifacts = $state<ArtifactEntry[]>([]);
	let artifact = $state<string>();
	let artifactWide = $state(false);
	let savesSeen = -1;

	const model = $derived(session ? info?.model : (spec.model ?? defaultModel));
	const mode = $derived<AgentMode>(
		session ? (info?.agent === 'plan' ? 'plan' : 'build') : spec.agent
	);
	const asking = $derived(permissions.length > 0);
	/** A running tool is work, not evidence the model is thinking. */
	const runningTool = $derived(
		messages.some((message) =>
			(message.content ?? []).some(
				(part) =>
					part.type === 'tool' &&
					(part.state?.status === 'running' ||
						part.state?.status === 'pending' ||
						part.state?.status === 'starting')
			)
		)
	);
	const turns = $derived(mergeTurns(messages));
	$effect(() => {
		if (!onEditorProgress) return;
		const lastRequest = messages.findLast((message) => message.type === 'user');
		const request =
			lastRequest?.text ?? lastRequest?.content?.find((part) => part.type === 'text')?.text;
		const latestTurns = lastRequest ? messages.slice(messages.lastIndexOf(lastRequest) + 1) : [];
		const report = latestTurns
			.flatMap((message) => message.content ?? [])
			.findLast(
				(part) =>
					part.type === 'tool' &&
					part.state?.status === 'completed' &&
					(part.state.input as { operation?: string } | undefined)?.operation === 'report'
			);
		const reportedGoal = (report?.state?.input as { goal?: unknown } | undefined)?.goal;
		const goal = typeof reportedGoal === 'string' ? reportedGoal : undefined;
		const steps = messages.flatMap((message) =>
			(message.content ?? []).flatMap((part) => {
				if (part.type !== 'tool' || !part.state) return [];
				const input = part.state.input as Record<string, unknown> | undefined;
				const label =
					typeof input?.goal === 'string'
						? input.goal
						: input?.operation === 'stage_page'
							? 'Stage Page changes for review'
							: input?.operation === 'read_page'
								? 'Read the current Page'
								: input?.operation === 'output'
									? 'Check command output'
									: 'Prepare the working copy';
				return [{ id: String(part.id), label, status: part.state.status ?? 'pending' }];
			})
		);
		const state = { busy, goal, request, steps };
		untrack(() => onEditorProgress?.(state));
	});

	const tools = $derived<Tools>(session ? (info?.tools ?? TOOL_DEFAULTS) : spec.tools);
	const toolCount = $derived(Object.values(tools).filter((access) => access !== 'off').length);
	const contextWindow = $derived(
		model
			? models.find((m) => m.id === model.id && m.providerID === model.providerID)?.context
			: undefined
	);
	/** Finished writes to artifacts/; a change reloads the artifact list and the open artifact. */
	const saves = $derived(
		messages.reduce(
			(count, m) =>
				count +
				(m.content ?? []).filter((p) => p.state?.status === 'completed' && artifactOf(p)).length,
			0
		)
	);

	/** Read a chat action without caching and return the JSON value. */
	async function get<T>(action: string, extra: Record<string, string> = {}): Promise<T> {
		const response = await fetch(`/api/ai/chat?${new URLSearchParams({ action, ...extra })}`, {
			cache: 'no-store'
		});
		if (!response.ok)
			throw new Error(
				(await response.json().catch(() => ({}))).message ?? 'Cannot reach OpenCode.'
			);
		return (await response.json()) as T;
	}
	/** Perform one explicit mutation. `session` defaults to the shown session. */
	async function post<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
		const response = await fetch('/api/ai/chat', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action, session, ...body })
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
	/** Display name of a model reference. */
	function modelName(ref: ModelRef): string {
		return models.find((m) => m.id === ref.id && m.providerID === ref.providerID)?.name ?? ref.id;
	}
	/** Load the models of the connected providers. OpenCode may still be loading its catalog. */
	async function loadModels() {
		modelsLoading = true;
		try {
			const [result, status] = await Promise.all([
				get<{ data: ChatModel[]; default: ModelRef | null; policy?: 'openwork' | 'all' }>('models'),
				get<{ available: boolean; connected: boolean }>('openwork').catch(() => undefined)
			]);
			if (disposed) return;
			models = result.data;
			defaultModel = result.default ?? undefined;
			policy = result.policy ?? 'all';
			openwork = status;
		} catch (cause) {
			if (!disposed) failed(cause);
		} finally {
			modelsLoading = false;
		}
	}
	/** After an OpenWork sign-in, load the models again while the plugin registers them. */
	function signedIn() {
		openworkDone = true;
		for (const delay of [0, 2000, 5000, 10000])
			setTimeout(() => {
				if (!disposed) void loadModels();
			}, delay);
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
			if (revision !== eventRevision) return scheduleSnapshot();
			messages = [...(result.messages ?? [])].reverse();
			inbox = result.inbox ?? [];
			permissions = result.permissions ?? [];
			busy = result.busy;
			info = result.info;
		} catch (cause) {
			if (!disposed && currentEpoch === epoch && requested === session) failed(cause);
		}
	}
	/** Refresh after bursts of events; text deltas stay immediate and do not poll per token. */
	function scheduleSnapshot() {
		clearTimeout(refreshTimer);
		refreshTimer = setTimeout(() => {
			void refreshSnapshot();
			onChanged();
		}, 350);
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
	/** Apply text, reasoning and tool parts of one live event to its assistant message. */
	function applyPart(kind: string, data: Record<string, unknown>) {
		if (typeof data.assistantMessageID !== 'string') return;
		const ordinal = data.ordinal;
		const partType = kind.startsWith('session.text.')
			? 'text'
			: kind.startsWith('session.reasoning.')
				? 'reasoning'
				: '';
		if (
			partType &&
			typeof ordinal === 'number' &&
			Number.isInteger(ordinal) &&
			ordinal >= 0 &&
			ordinal < 10000
		)
			updatePart(data.assistantMessageID, (parts) => {
				while (parts.length <= ordinal) parts.push({ type: 'unknown' });
				if (parts[ordinal].type !== partType) parts[ordinal] = { type: partType, text: '' };
				if (kind.endsWith('.delta') && typeof data.delta === 'string')
					parts[ordinal].text = (parts[ordinal].text ?? '') + data.delta;
				if (kind.endsWith('.ended') && typeof data.text === 'string')
					parts[ordinal].text = data.text;
			});
		if (!kind.startsWith('session.tool.') || typeof data.id !== 'string') return;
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
				part.state = { ...part.state, status: 'error', error: data.error as { message?: string } };
		});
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
		applyPart(kind, data);
		if (!kind.endsWith('.delta')) scheduleSnapshot();
	}
	/** Show one session. EventSource reconnects; each open reloads the snapshot. */
	function selectSession(id: string | null) {
		const currentEpoch = ++epoch;
		source?.close();
		source = undefined;
		clearTimeout(refreshTimer);
		messages = [];
		inbox = [];
		permissions = [];
		info = undefined;
		busy = false;
		errorText = '';
		nearBottom = true;
		artifacts = [];
		artifact = undefined;
		savesSeen = -1;
		if (!id) return;
		const stream = (source = new EventSource(
			`/api/ai/chat?${new URLSearchParams({ action: 'events', session: id })}`
		));
		stream.onopen = () => {
			if (currentEpoch === epoch) void refreshSnapshot(currentEpoch);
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
	/** Send exactly once per message; keep the draft when the request fails. */
	async function send(text = draft) {
		if (!text.trim() || working || busy) return;
		const key = JSON.stringify([session, text]);
		if (pendingPrompt?.key !== key)
			pendingPrompt = { key, id: `msg_${crypto.randomUUID().replaceAll('-', '')}` };
		const id = pendingPrompt.id;
		working = true;
		errorText = '';
		try {
			let target = session;
			if (!target) {
				const created = await post<{ data: { id: string } }>('create', {
					worksIn: spec.worksIn,
					agent: spec.agent,
					tools: spec.tools,
					...(artifactEditor ? { artifactEditor } : {}),
					...(model ? { model } : {})
				});
				target = created.data.id;
				// A retry after a failed prompt reuses the created session and the same message ID.
				pendingPrompt = { key: JSON.stringify([target, text]), id };
				onCreated(target);
			}
			await post('prompt', { session: target, text, id });
			pendingPrompt = undefined;
			if (disposed) return;
			if (draft === text) draft = '';
			busy = true;
			scheduleSnapshot();
		} catch (cause) {
			failed(cause);
		} finally {
			working = false;
		}
	}
	/** Interrupt the current turn; a browser disconnect never interrupts a turn. */
	async function stop() {
		if (working || !session) return;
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
	/** Reply to one permission request. The server still owns the policy. */
	async function reply(permission: ChatPermission, decision: 'once' | 'session' | 'reject') {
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
	/** Change the model: for this session at once, or for the session that the first send creates. */
	async function changeModel(next: ModelRef) {
		if (!session) return onSpec({ model: next });
		try {
			await post('model', { model: next });
			if (info) info = { ...info, model: next };
			scheduleSnapshot();
		} catch (cause) {
			failed(cause);
		}
	}
	/** Change between Build and Plan. */
	async function changeMode(next: AgentMode) {
		if (!session) return onSpec({ agent: next });
		try {
			await post('agent', { agent: next });
			if (info) info = { ...info, agent: next };
			scheduleSnapshot();
		} catch (cause) {
			failed(cause);
		}
	}
	/** Change the tool access of this session, or of the session that the first send creates. */
	async function changeTools(next: Tools) {
		if (!session) return onSpec({ tools: next });
		const before = info;
		if (info) info = { ...info, tools: next };
		try {
			await post('tools', { tools: next });
			scheduleSnapshot();
		} catch (cause) {
			info = before;
			failed(cause);
		}
	}
	/** Load the HTML artifacts of the shown session. */
	async function loadArtifacts() {
		const requested = session;
		if (!requested) return;
		try {
			const result = await get<{ data: ArtifactEntry[] }>('artifacts', { session: requested });
			if (!disposed && requested === session) artifacts = result.data;
		} catch {
			/* A session without a folder has no artifacts. */
		}
	}
	/** Open an artifact beside the chat. */
	function openArtifact(path: string) {
		artifact = path;
		void loadArtifacts();
	}
	/** The container, command and goal of a permission request. */
	function askOf(permission: ChatPermission) {
		const input = (permission.metadata?.input ?? {}) as Record<string, unknown>;
		const target = typeof input.target_id === 'string' ? input.target_id : undefined;
		return {
			container: target ? (containerOf(target)?.name ?? target) : undefined,
			command:
				typeof input.command === 'string'
					? input.command
					: typeof input.text === 'string'
						? input.text
						: '',
			goal: typeof input.goal === 'string' ? input.goal : permission.message,
			sessionWide: permission.action.startsWith('devharbour_')
		};
	}
	/** Keep the feed pinned only while the operator reads the newest content. */
	function watchScroll() {
		if (feed) nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 96;
	}

	$effect(() => {
		if (session === shown) return;
		shown = session;
		selectSession(session);
	});
	$effect(() => {
		// Read nested content so streaming deltas also trigger pinned autoscroll.
		void JSON.stringify([messages, inbox, permissions]);
		if (mobile) void errorText;
		if (visible && nearBottom)
			void tick().then(() => {
				if (feed && nearBottom) feed.scrollTop = feed.scrollHeight;
			});
	});
	$effect(() => {
		const scroll = feed;
		if (!mobile || !session || !visible || !scroll) return;
		// The keyboard and composer can resize the feed without changing any messages.
		const observer = new ResizeObserver(() => {
			if (nearBottom) scroll.scrollTop = scroll.scrollHeight;
		});
		observer.observe(scroll);
		return () => observer.disconnect();
	});
	$effect(() => {
		// Reload artifacts when a write finishes, and once per shown session.
		if (!session || saves === savesSeen) return;
		savesSeen = saves;
		void loadArtifacts();
	});
	onMount(() => {
		void loadModels();
		return () => {
			disposed = true;
			epoch++;
			source?.close();
			clearTimeout(refreshTimer);
		};
	});
</script>

{#snippet welcome()}
	{#if !session}
		<div class={mobile ? 'mb-3 text-left' : 'mb-6 text-center'}>
			<h2 class="text-2xl font-semibold tracking-tight">What are we working on?</h2>
			<p class="mt-2 text-sm opacity-80">
				Chat with Brimi, or choose the containers he can work in.
			</p>
		</div>
	{/if}
{/snippet}

{#snippet notices()}
	<RequestError message={errorText} source="Brimi" />
	{#if ((openwork?.available && !openwork.connected) || openworkDone) && !openworkHidden}
		<div class="mb-3">
			<AgentOpenWork onDone={signedIn} onDismiss={() => (openworkHidden = true)} />
		</div>
	{/if}
	{#if asking}<p class="mb-2 text-sm text-[#b48ead]">
			OpenCode waits for your answer above. Stop ends the turn.
		</p>{/if}
{/snippet}

<div class="flex h-full min-h-0">
	<div
		class="flex h-full min-h-0 min-w-0 flex-[3] flex-col"
		class:overflow-y-auto={!mobile && !session}
	>
		<div
			bind:this={feed}
			onscroll={watchScroll}
			class="min-h-0 flex-1 overflow-y-auto {mobile ? 'overscroll-contain' : ''}"
			data-brimi-scroll
			hidden={!mobile && !session}
		>
			{#if session}
				<div class="mx-auto max-w-3xl space-y-4 {mobile ? 'px-4 py-4' : 'px-6 py-8'}">
					{#each turns as message, index (message.id)}
						<ChatMessage
							{message}
							lead={message.type === 'assistant' && turns[index - 1]?.type === 'user'}
							{modelName}
							{containerOf}
							onStats={() => (inspecting = true)}
							onOpenArtifact={openArtifact}
						/>
					{/each}
					{#each inbox as item (item.id)}
						{#if item.payload?.text}
							<article
								class="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-[#88c0d0]/60 px-4 py-2.5"
								aria-label="Queued message"
							>
								<div class="text-[15px] leading-7 whitespace-pre-wrap">{item.payload.text}</div>
								<div class="mt-1 text-xs opacity-60">Queued</div>
							</article>
						{/if}
					{/each}
					{#each permissions as permission (permission.id)}
						{@const ask = askOf(permission)}
						<section
							class="agent-ask rounded-xl border border-[#b48ead]/50 bg-[#b48ead]/10 p-4"
							aria-label="Permission request"
						>
							<div class="flex items-center gap-2 text-sm font-semibold">
								<ShieldCheck size={16} class="text-[#b48ead]" />
								{#if ask.container}<span
										>Run a command in <span class="font-mono">{ask.container}</span>?</span
									>
								{:else}<span
										>OpenCode asks to use <span class="font-mono">{permission.action}</span></span
									>{/if}
							</div>
							{#if ask.goal}<p class="mt-1 text-sm leading-6 opacity-80">{ask.goal}</p>{/if}
							{#if ask.command}
								<pre
									class="mt-2 overflow-x-auto rounded-lg bg-[#2e3440]/10 px-3 py-2 font-mono text-sm dark:bg-[#242933]">{ask.command}</pre>
							{:else if permission.resources.length}
								<ul class="mt-2 font-mono text-sm">
									{#each permission.resources as resource, i (i)}<li class="break-all">
											{resource}
										</li>{/each}
								</ul>
							{/if}
							<div class="mt-3 flex flex-wrap items-center gap-2" class:mobile-ask={mobile}>
								<button
									type="button"
									class="flex h-8 items-center gap-1.5 rounded-lg bg-[#88c0d0] px-3 text-sm font-semibold text-[#2e3440] disabled:opacity-60"
									disabled={working}
									onclick={() => reply(permission, 'once')}><Check size={15} />Allow once</button
								>
								{#if ask.sessionWide}
									<button
										type="button"
										class="h-8 rounded-lg border border-[#d8dee9] px-3 text-sm hover:bg-[#88c0d0]/15 disabled:opacity-60 dark:border-[#4c566a]"
										disabled={working}
										onclick={() => reply(permission, 'session')}>Allow for this session</button
									>
								{/if}
								<button
									type="button"
									class="flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm hover:bg-[#88c0d0]/15 disabled:opacity-60"
									disabled={working}
									onclick={() => reply(permission, 'reject')}><X size={15} />Deny</button
								>
							</div>
						</section>
					{/each}
					{#if busy && !asking}
						<div
							class="flex items-center gap-2 text-sm opacity-80"
							role="status"
							aria-live="polite"
						>
							{#if mobile && !runningTool}<img
									src={brimiIcon}
									alt=""
									class="brimi-thinking h-7 w-8 object-contain"
								/>Brimi is thinking{:else}<span class="agent-live size-2 rounded-full bg-[#88c0d0]"
								></span>Working{/if}
						</div>
					{/if}
				</div>
			{/if}
			{#if mobile}
				<div class="mx-auto w-full max-w-3xl px-3">
					{@render welcome()}
					{#if !session && start}{@render start((text) => (draft = text))}{/if}
					{@render notices()}
				</div>
			{/if}
		</div>

		<div
			class="mx-auto w-full max-w-3xl {mobile
				? 'shrink-0 px-3 pb-2'
				: session
					? 'px-6 pb-5'
					: 'my-auto px-6 py-8'}"
		>
			{#if !mobile}{@render welcome()}{@render notices()}{/if}
			<div class={mobile ? 'mt-2' : 'mt-14'}>
				<div
					data-brimi-composer
					class="relative {mobile
						? 'rounded-xl'
						: 'rounded-2xl'} border border-[#d8dee9] bg-white shadow-[0_1px_2px_#0001,0_8px_24px_#0001] transition-shadow focus-within:shadow-[0_1px_2px_#0002,0_10px_28px_#0002] dark:border-[#4c566a] dark:bg-[#3b4252]"
				>
					{#if !mobile}
						<img
							src={brimiIcon}
							alt=""
							width="50"
							height="42"
							data-brimi-perch
							class="pointer-events-none absolute bottom-full left-6"
							class:brimi-working={busy}
						/>
					{/if}
					<textarea
						bind:value={draft}
						rows={Math.min(8, Math.max(2, draft.split('\n').length))}
						{placeholder}
						aria-label="Message to Brimi"
						class="block w-full resize-none border-0 bg-transparent px-4 pt-3 {mobile
							? 'max-h-[min(7rem,calc(var(--visual-viewport-height,100dvh)*0.32))] text-base'
							: 'text-[15px]'} leading-6 shadow-none ring-0 outline-none placeholder:opacity-60 focus:ring-0 focus:outline-none focus-visible:outline-none"
						onkeydown={(event) => {
							if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
								event.preventDefault();
								void send();
							}
						}}
					></textarea>
					<div class="flex min-h-11 flex-wrap items-center gap-1.5 px-2 pb-1">
						{#if !artifactEditor}<AgentModeSwitch
								{mode}
								{mobile}
								disabled={working}
								onChange={(next) => void changeMode(next)}
							/>{/if}
						{#if !mobile}
							<AgentModelPicker
								{models}
								value={model}
								loading={modelsLoading}
								disabled={working}
								{policy}
								signIn={openwork?.available && !openwork.connected
									? () => (openworkHidden = false)
									: undefined}
								onReload={() => void loadModels()}
								onChange={(next) => void changeModel(next)}
							/>
							{#if !artifactEditor}<button
									type="button"
									class="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm hover:bg-[#88c0d0]/15 {inspecting
										? 'bg-[#88c0d0]/15'
										: ''}"
									aria-label="Tools in this session: {toolCount} of 3 on"
									title="Tools in this session"
									aria-pressed={inspecting}
									onclick={() => (inspecting = !inspecting)}><Wrench size={14} />{toolCount}</button
								>{/if}
						{/if}
						{#if (mobile || !session) && draftWorksIn}{@render draftWorksIn()}{/if}
						<div class="flex-1"></div>
						{#if !busy}<span class="hidden text-xs opacity-60 md:inline"
								>Enter sends · Shift+Enter adds a line</span
							>{/if}
						{#if busy}
							<button
								type="button"
								class="flex {mobile
									? 'min-h-11 rounded-lg'
									: 'h-8 rounded-full'} shrink-0 items-center gap-1.5 bg-[#d8dee9] px-3 text-sm font-medium active:scale-95 dark:bg-[#4c566a]"
								disabled={working}
								onclick={stop}><Square size={13} />Stop</button
							>
						{:else}
							<button
								type="button"
								class="grid {mobile
									? 'size-11 rounded-lg'
									: 'size-8 rounded-full'} shrink-0 place-items-center bg-[#88c0d0] text-[#2e3440] transition hover:brightness-105 active:scale-95 disabled:opacity-30"
								aria-label="Send"
								disabled={!draft.trim() || working}
								onclick={() => send()}><ArrowUp size={16} /></button
							>
						{/if}
					</div>
				</div>
			</div>
			{#if !mobile && !session && start}{@render start((text) => (draft = text))}{/if}
		</div>
	</div>
	{#if session && artifact}
		<div class={mobile ? 'fixed inset-0 z-40 bg-m-screen' : 'contents'}>
			<AgentArtifact
				{session}
				path={artifact}
				revision={saves}
				wide={artifactWide}
				onWide={(wide) => (artifactWide = wide)}
				onClose={() => (artifact = undefined)}
			/>
		</div>
	{/if}
	{#if inspecting && !mobile}
		<AgentInspector
			{messages}
			{tools}
			cost={info?.cost}
			tokens={info?.tokens}
			context={contextWindow}
			{artifacts}
			draft={!session}
			disabled={working}
			onTools={(next) => void changeTools(next)}
			onOpenArtifact={openArtifact}
			onClose={() => (inspecting = false)}
		/>
	{/if}
</div>
{#if mobile}
	<MSheet open={inspecting} title="Session settings" onClose={() => (inspecting = false)}>
		<div class="px-4 py-2">
			<label class="block text-sm font-semibold" for="mobile-agent-model">Model</label>
			<select
				id="mobile-agent-model"
				aria-label="Model"
				class="mt-2 min-h-11 w-full rounded-lg border border-m-edge bg-m-surface px-3 text-m-ink"
				value={model ? JSON.stringify(model) : ''}
				disabled={working || modelsLoading}
				onchange={(event) => {
					if (event.currentTarget.value)
						void changeModel(JSON.parse(event.currentTarget.value) as ModelRef);
				}}
			>
				{#if !model}<option value="">Default model</option
					>{:else if !models.some((candidate) => candidate.id === model.id && candidate.providerID === model.providerID)}<option
						value={JSON.stringify(model)}>{model.id}</option
					>{/if}
				{#each models as option (`${option.providerID}/${option.id}`)}<option
						value={JSON.stringify({ id: option.id, providerID: option.providerID })}
						>{option.name} · {option.provider ?? option.providerID}</option
					>{/each}
			</select>
		</div>
		<AgentInspector
			{messages}
			{tools}
			cost={info?.cost}
			tokens={info?.tokens}
			context={contextWindow}
			{artifacts}
			draft={!session}
			disabled={working}
			embedded
			onTools={(next) => void changeTools(next)}
			onOpenArtifact={(path) => {
				inspecting = false;
				openArtifact(path);
			}}
			onClose={() => (inspecting = false)}
		/>
	</MSheet>
{/if}

<style>
	.mobile-ask :global(button) {
		min-height: 44px;
	}
	.brimi-thinking {
		animation: brimi-think 1.4s ease-in-out infinite;
		image-rendering: pixelated;
	}
	@keyframes brimi-think {
		0%,
		100% {
			transform: translateY(0);
		}
		50% {
			transform: translateY(-3px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.brimi-thinking {
			animation: none;
		}
	}

	@media (prefers-reduced-motion: no-preference) {
		.brimi-working {
			animation: brimi-hop 650ms ease-out;
		}
	}
	@keyframes brimi-hop {
		30% {
			transform: translateY(-8px);
		}
		65% {
			transform: translateY(0);
		}
		80% {
			transform: translateY(-2px);
		}
	}

	.agent-live {
		animation: agent-breathe 3.2s ease-in-out infinite;
	}
	.agent-ask {
		animation: agent-ask 2.4s ease-in-out infinite;
	}
	@keyframes agent-breathe {
		0%,
		100% {
			opacity: 0.5;
			transform: scale(0.85);
		}
		50% {
			opacity: 1;
			transform: scale(1);
		}
	}
	@keyframes agent-ask {
		0%,
		100% {
			box-shadow: 0 0 0 0 #b48ead00;
		}
		50% {
			box-shadow: 0 0 0 4px #b48ead33;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.agent-live,
		.agent-ask {
			animation: none;
		}
	}
</style>

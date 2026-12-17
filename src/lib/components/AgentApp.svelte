<!--
	The Agent app: every Agent session in a history rail, the selected session as Chat or TUI.
	Sessions start in an empty scratch folder and work only in the containers in Works in, under
	the DevHarbour grants that Brain also uses. Both views stay mounted while switching.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { ChartColumn, MessageSquare, PanelLeftOpen, SquareTerminal } from 'lucide-svelte';
	import type { ContainerData } from '$lib/types';
	import { TOOL_DEFAULTS, usd, type AgentContainer, type AgentSession } from '$lib/chatTypes';
	import { formatRemaining, useBrainAccess } from '$lib/brainAccess.svelte';
	import { isAppContainer } from '$lib/devcontainerIdentity';
	import NativeChat, { type AgentSpec } from './NativeChat.svelte';
	import AgentTerminal from './AgentTerminal.svelte';
	import AgentSessionList from './AgentSessionList.svelte';
	import AgentWorksIn from './AgentWorksIn.svelte';
	import AgentStart from './AgentStart.svelte';
	import BrainAccessDialog from './BrainAccessDialog.svelte';
	import RequestError from './RequestError.svelte';

	interface Props {
		containers: ContainerData[];
		visible: boolean;
		requestedSession?: string | null;
	}
	let { containers, visible, requestedSession = null }: Props = $props();
	const access = useBrainAccess();

	let sessions = $state<AgentSession[]>([]);
	let active = $state<string | null>(null);
	let mode = $state<'chat' | 'tui'>('chat');
	let terminalOpened = $state(false);
	let rail = $state(true);
	/** Session panel with usage, tools and artifacts */
	let inspecting = $state(false);
	let renaming = $state<string | null>(null);
	let spec = $state<AgentSpec>({ worksIn: [], agent: 'build', tools: { ...TOOL_DEFAULTS } });
	let granting = $state<ContainerData>();
	let archived = $state<AgentSession>();
	let listError = $state('');
	let archiveTimer: ReturnType<typeof setTimeout> | undefined;

	const running = $derived(containers.filter((c) => c.state === 'running' && isAppContainer(c)));
	/** Running containers with their grant time, for Works in. */
	const options = $derived<AgentContainer[]>(
		running.map((c) => {
			const grant = access?.grantFor(c.id);
			// Docker reports names with a leading slash; Works in and grants use the bare name.
			const name = c.name.replace(/^\/+/, '');
			return {
				name,
				label: c.projectName || name,
				left: grant && access ? formatRemaining(grant.expiresAt, access.now) : undefined
			};
		})
	);
	const current = $derived(sessions.find((s) => s.id === active));
	const labelOf = (name: string) => options.find((o) => o.name === name)?.label ?? name;
	const first = $derived(current?.worksIn[0] ?? spec.worksIn[0]);

	/** The container behind a grant target ID, for transcript cards and requests. */
	function containerOf(target: string) {
		const grant = access?.status?.grants.find((g) => g.id === target);
		return grant ? { name: grant.containerName, label: labelOf(grant.containerName) } : undefined;
	}
	/** Send one Agent action to the bridge. */
	async function post(action: string, body: Record<string, unknown>) {
		const response = await fetch('/api/ai/chat', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action, ...body })
		});
		if (!response.ok)
			throw new Error(
				(await response.json().catch(() => ({}))).message ?? 'OpenCode request failed.'
			);
	}
	/** Reload the session history. */
	async function loadSessions() {
		try {
			const response = await fetch('/api/ai/chat?action=sessions', { cache: 'no-store' });
			if (!response.ok)
				throw new Error(
					(await response.json().catch(() => ({}))).message ?? 'Cannot reach OpenCode.'
				);
			sessions = ((await response.json()) as { data: AgentSession[] }).data;
			listError = '';
		} catch (cause) {
			listError = cause instanceof Error ? cause.message : 'Cannot reach OpenCode.';
		}
	}
	/** Open the grant review for one container by name. */
	function grant(name: string) {
		granting = running.find((c) => c.name.replace(/^\/+/, '') === name);
	}
	/** Change Works in of the open session, or of the session that the first send creates. */
	async function changeWorksIn(names: string[]) {
		if (!current) {
			spec = { ...spec, worksIn: names };
			return;
		}
		const id = current.id;
		sessions = sessions.map((s) => (s.id === id ? { ...s, worksIn: names } : s));
		try {
			await post('worksIn', { session: id, worksIn: names });
		} catch (cause) {
			listError = cause instanceof Error ? cause.message : 'OpenCode request failed.';
			void loadSessions();
		}
	}
	/** Save a new title. */
	async function rename(id: string, title: string) {
		renaming = null;
		const text = title.trim();
		if (!text || text === sessions.find((s) => s.id === id)?.title) return;
		sessions = sessions.map((s) => (s.id === id ? { ...s, title: text } : s));
		try {
			await post('rename', { session: id, title: text });
		} catch (cause) {
			listError = cause instanceof Error ? cause.message : 'OpenCode request failed.';
		}
		void loadSessions();
	}
	/** Archive a session and offer Undo for a few seconds. */
	async function archive(id: string) {
		const session = sessions.find((s) => s.id === id);
		if (!session) return;
		try {
			await post('archive', { session: id, archived: true });
			sessions = sessions.filter((s) => s.id !== id);
			if (active === id) active = null;
			archived = session;
			clearTimeout(archiveTimer);
			archiveTimer = setTimeout(() => (archived = undefined), 8000);
		} catch (cause) {
			listError = cause instanceof Error ? cause.message : 'OpenCode request failed.';
		}
	}
	/** Restore the session that was just archived. */
	async function undoArchive() {
		const session = archived;
		archived = undefined;
		if (!session) return;
		try {
			await post('archive', { session: session.id, archived: false });
		} catch (cause) {
			listError = cause instanceof Error ? cause.message : 'OpenCode request failed.';
		}
		void loadSessions();
	}
	/** Show a session, or the new-session view for null. */
	function open(id: string | null) {
		active = id;
		renaming = null;
		if (id === null) mode = 'chat';
	}

	// Follow a library link once, without resetting normal navigation within Agent.
	$effect(() => {
		const requested = requestedSession;
		if (requested && /^ses[A-Za-z0-9_-]{1,120}$/.test(requested))
			untrack(() => {
				mode = 'chat';
				open(requested);
			});
	});

	// Running sessions and answers change without this browser: poll the history while visible.
	$effect(() => {
		if (!visible) return;
		void loadSessions();
		const timer = setInterval(() => void loadSessions(), 5000);
		return () => clearInterval(timer);
	});
	onMount(() => () => clearTimeout(archiveTimer));
</script>

<div class="flex h-full min-h-0 bg-[#eceff4] text-[#2e3440] dark:bg-[#2e3440] dark:text-[#eceff4]">
	{#if rail}
		<AgentSessionList
			{sessions}
			activeId={active}
			{labelOf}
			onOpen={open}
			onRename={(id) => {
				open(id);
				renaming = id;
			}}
			onArchive={(id) => void archive(id)}
			onTui={(id) => {
				open(id);
				terminalOpened = true;
				mode = 'tui';
			}}
			onHide={() => (rail = false)}
		/>
	{/if}
	<div class="flex min-w-0 flex-1 flex-col">
		<header
			class="flex h-12 shrink-0 items-center gap-3 border-b border-[#d8dee9] px-4 dark:border-[#434c5e]"
		>
			{#if !rail}
				<button
					type="button"
					class="grid size-8 shrink-0 place-items-center rounded-lg opacity-70 hover:bg-[#88c0d0]/15 hover:opacity-100"
					aria-label="Show sessions"
					title="Show sessions"
					onclick={() => (rail = true)}><PanelLeftOpen size={16} /></button
				>
			{/if}
			{#if current && renaming === current.id}
				<!-- svelte-ignore a11y_autofocus -->
				<input
					autofocus
					value={current.title}
					aria-label="Session title"
					class="h-8 min-w-0 flex-1 rounded-lg border border-[#88c0d0] bg-white px-2 font-semibold outline-none dark:bg-[#3b4252]"
					onblur={(event) => void rename(current.id, event.currentTarget.value)}
					onkeydown={(event) => {
						if (event.key === 'Enter') void rename(current.id, event.currentTarget.value);
						if (event.key === 'Escape') renaming = null;
					}}
				/>
			{:else}
				<button
					type="button"
					class="min-w-0 shrink truncate text-left font-semibold"
					title={current ? 'Double-click to rename' : undefined}
					ondblclick={() => current && (renaming = current.id)}
				>
					{current ? current.title || 'New session' : 'New session'}
				</button>
			{/if}
			<div class="flex-1"></div>
			{#if current && mode === 'chat'}
				<AgentWorksIn
					selected={current.worksIn}
					{options}
					onChange={(names) => void changeWorksIn(names)}
					onGrant={grant}
				/>
			{/if}
			<div
				class="flex shrink-0 gap-0.5 rounded-lg bg-[#e5e9f0] p-0.5 dark:bg-[#3b4252]"
				role="group"
				aria-label="Brimi view"
			>
				<button
					type="button"
					class="view-button"
					class:chosen={mode === 'chat'}
					aria-pressed={mode === 'chat'}
					onclick={() => (mode = 'chat')}><MessageSquare size={14} /> Chat</button
				>
				<button
					type="button"
					class="view-button"
					class:chosen={mode === 'tui'}
					aria-pressed={mode === 'tui'}
					onclick={() => {
						terminalOpened = true;
						mode = 'tui';
					}}><SquareTerminal size={14} /> TUI</button
				>
			</div>
			{#if mode === 'chat'}
				<button
					type="button"
					class="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm tabular-nums hover:bg-[#88c0d0]/15 {inspecting
						? 'bg-[#88c0d0]/20'
						: 'opacity-80'}"
					aria-label="Session usage and tools"
					aria-pressed={inspecting}
					title="Session usage and tools"
					onclick={() => (inspecting = !inspecting)}
					><ChartColumn size={15} />{#if current?.cost}<span class="hidden lg:inline"
							>{usd(current.cost)}</span
						>{/if}</button
				>
			{/if}
		</header>
		{#if archived || listError}
			<div class="mx-auto w-full max-w-3xl px-6 pt-3">
				{#if archived}
					<div
						class="flex items-center gap-3 rounded-xl bg-[#e5e9f0] px-4 py-2 text-sm dark:bg-[#3b4252]"
						role="status"
					>
						<span class="min-w-0 flex-1 truncate">Archived “{archived.title || 'New session'}”</span
						>
						<button
							type="button"
							class="rounded-lg px-2 py-1 font-medium hover:bg-[#88c0d0]/20"
							onclick={() => void undoArchive()}>Undo</button
						>
					</div>
				{/if}
				<RequestError message={listError} source="Agent sessions" />
			</div>
		{/if}
		<div class="relative min-h-0 flex-1">
			<div class="absolute inset-0" hidden={mode !== 'chat'} inert={mode !== 'chat'}>
				<NativeChat
					session={active}
					visible={visible && mode === 'chat'}
					{spec}
					bind:inspecting
					placeholder={first
						? `Ask Brimi to work in ${labelOf(first)}`
						: current
							? 'Reply to Brimi'
							: 'Ask Brimi anything'}
					{containerOf}
					onSpec={(patch) => (spec = { ...spec, ...patch })}
					onCreated={(id) => {
						active = id;
						spec = { worksIn: [], agent: 'build', tools: { ...TOOL_DEFAULTS } };
						void loadSessions();
					}}
					onChanged={() => void loadSessions()}
				>
					{#snippet start(suggest)}
						<AgentStart {options} selected={spec.worksIn} onSuggest={suggest} />
					{/snippet}
					{#snippet draftWorksIn()}
						<AgentWorksIn
							{options}
							selected={spec.worksIn}
							onChange={(names) => void changeWorksIn(names)}
							onGrant={grant}
							inComposer
						/>
					{/snippet}
				</NativeChat>
			</div>
			{#if terminalOpened}
				<div class="absolute inset-0" hidden={mode !== 'tui'} inert={mode !== 'tui'}>
					<AgentTerminal session={active} visible={visible && mode === 'tui'} />
				</div>
			{/if}
		</div>
	</div>
</div>
{#if granting && access}
	<BrainAccessDialog {access} container={granting} onClose={() => (granting = undefined)} />
{/if}

<style>
	.view-button {
		display: flex;
		gap: 0.4rem;
		align-items: center;
		border-radius: 0.375rem;
		padding: 0.3rem 0.65rem;
		font-size: 0.8rem;
		opacity: 0.75;
	}
	.view-button:hover {
		opacity: 1;
	}
	.view-button.chosen {
		background: #fff;
		font-weight: 600;
		opacity: 1;
		box-shadow: 0 1px 2px #0002;
	}
	:global(.dark) .view-button.chosen {
		background: #4c566a;
	}
</style>

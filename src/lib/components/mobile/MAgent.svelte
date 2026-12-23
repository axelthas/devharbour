<!-- Phone shell around the shared Brimi chat bridge. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { pushState } from '$app/navigation';
	import { page } from '$app/state';
	import { History, Plus, Settings2 } from 'lucide-svelte';
	import { TOOL_DEFAULTS, type AgentContainer, type AgentSession } from '$lib/chatTypes';
	import { formatRemaining, useBrainAccess } from '$lib/brainAccess.svelte';
	import { buildActivity } from '$lib/brainActivity';
	import { isEndingSoon } from '$lib/brainAlerts';
	import { useMobileDashboard } from '$lib/mobile/dashboard.svelte';
	import { visualViewportState } from '$lib/visualViewport.svelte';
	import type { ContainerData } from '$lib/types';
	import type { AgentSpec } from '../NativeChat.svelte';
	import NativeChat from '../NativeChat.svelte';
	import AgentStart from '../AgentStart.svelte';
	import BrainAccessDialog from '../BrainAccessDialog.svelte';
	import RequestError from '../RequestError.svelte';
	import MAgentWorksIn from './MAgentWorksIn.svelte';
	import MIconButton from './MIconButton.svelte';
	import MNavBar from './MNavBar.svelte';
	import MSheet from './MSheet.svelte';

	const dashboard = useMobileDashboard();
	const access = useBrainAccess();
	let sessions = $state<AgentSession[]>([]);
	const active = $derived(page.state.brimiSession ?? null);
	const keyboardOpen = $derived(visualViewportState.keyboardOpen);
	const docked = $derived(Boolean(active) || keyboardOpen);
	let spec = $state<AgentSpec>({ worksIn: [], agent: 'build', tools: { ...TOOL_DEFAULTS } });
	let history = $state(false);
	let inspecting = $state(false);
	let granting = $state<ContainerData>();
	let listError = $state('');
	const running = $derived(
		dashboard.containers.filter((container) => container.state === 'running')
	);
	const options = $derived<AgentContainer[]>(
		running.map((container) => {
			const grant = access?.grantFor(container.id);
			const name = container.name.replace(/^\/+/, '');
			return {
				name,
				label: container.composeService || container.projectName || name,
				left: grant && access ? formatRemaining(grant.expiresAt, access.now) : undefined
			};
		})
	);
	const brainStrip = $derived(
		Boolean(
			access &&
			(buildActivity(access.status).running > 0 ||
				(access.status?.grants ?? []).some((grant) => isEndingSoon(grant, access.now)))
		)
	);
	const current = $derived(sessions.find((session) => session.id === active));
	const chosen = $derived(active ? (current?.worksIn ?? []) : spec.worksIn);
	const labelOf = (name: string) => options.find((option) => option.name === name)?.label ?? name;
	/** Map a DevHarbour target ID to the container name shown in tool cards. */
	function containerOf(target: string) {
		const grant = access?.status?.grants.find((item) => item.id === target);
		return grant ? { name: grant.containerName, label: labelOf(grant.containerName) } : undefined;
	}
	/** Reload history without clearing it when a request fails. */
	async function loadSessions() {
		try {
			const response = await fetch('/api/ai/chat?action=sessions', { cache: 'no-store' });
			if (!response.ok)
				throw new Error(
					(await response.json().catch(() => ({}))).message ?? 'Cannot reach OpenCode.'
				);
			sessions = ((await response.json()) as { data: AgentSession[] }).data;
			listError = '';
		} catch (error) {
			listError = error instanceof Error ? error.message : 'Cannot reach OpenCode.';
		}
	}
	/** Open the operator's reviewed access dialog, never grant directly. */
	function grant(name: string) {
		granting = running.find((container) => container.name.replace(/^\/+/, '') === name);
	}
	/** Update the draft locally, or the open session through the existing bridge. */
	async function changeWorksIn(names: string[]) {
		if (!active) {
			spec = { ...spec, worksIn: names };
			return;
		}
		const id = active;
		sessions = sessions.map((session) =>
			session.id === id ? { ...session, worksIn: names } : session
		);
		try {
			const response = await fetch('/api/ai/chat', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'worksIn', session: id, worksIn: names })
			});
			if (!response.ok)
				throw new Error(
					(await response.json().catch(() => ({}))).message ?? 'Cannot update Works in.'
				);
		} catch (error) {
			listError = error instanceof Error ? error.message : 'Cannot update Works in.';
			void loadSessions();
		}
	}
	/** Keep the tab bar on the start screen and let phone Back close a session. */
	function open(id: string | null) {
		history = false;
		inspecting = false;
		if (id && id !== active) pushState('', { ...page.state, brimiSession: id });
		else if (!id && active) window.history.back();
	}
	$effect(() => {
		dashboard.ui.brimiSession = active ?? '';
	});
	onMount(() => {
		void loadSessions();
		const timer = setInterval(() => void loadSessions(), 5000);
		return () => {
			clearInterval(timer);
			dashboard.ui.brimiSession = '';
		};
	});
</script>

<div
	class="flex min-h-0 flex-col overflow-clip bg-m-screen text-m-ink"
	class:brimi-docked={docked}
	style:height="calc(var(--visual-viewport-height, 100dvh) - {docked
		? '0px'
		: `${brainStrip ? 156 : 76}px - env(safe-area-inset-bottom)`})"
	data-testid="mobile-brimi"
>
	{#if active}
		<MNavBar back={{ label: 'Brimi', onclick: () => open(null) }}>
			{#snippet right()}<MIconButton
					icon={Settings2}
					label="Session settings"
					onclick={() => (inspecting = true)}
				/>{/snippet}
		</MNavBar>
		{#if current?.title}<h2 class="truncate px-4 pt-1 text-[20px] font-semibold">
				{current.title}
			</h2>{/if}
	{:else}
		<MNavBar title="Brimi">
			{#snippet right()}<MIconButton
					icon={History}
					label="Sessions"
					onclick={() => {
						history = true;
						void loadSessions();
					}}
				/><MIconButton
					icon={Settings2}
					label="Session settings"
					onclick={() => (inspecting = true)}
				/>{/snippet}
		</MNavBar>
	{/if}
	{#if listError}<div class="px-4">
			<RequestError message={listError} source="Brimi sessions" />
		</div>{/if}
	<div class="relative min-h-0 flex-1">
		<div class="absolute inset-0">
			<NativeChat
				session={active}
				visible
				mobile
				{spec}
				bind:inspecting
				placeholder={chosen[0]
					? `Ask Brimi to work in ${labelOf(chosen[0])}`
					: active
						? 'Reply to Brimi'
						: 'Ask Brimi anything'}
				{containerOf}
				onSpec={(patch) => (spec = { ...spec, ...patch })}
				onCreated={(id) => {
					open(id);
					spec = { worksIn: [], agent: 'build', tools: { ...TOOL_DEFAULTS } };
					void loadSessions();
				}}
				onChanged={() => void loadSessions()}
			>
				{#snippet start(suggest)}<AgentStart
						{options}
						selected={spec.worksIn}
						onSuggest={suggest}
						mobile
					/>{/snippet}
				{#snippet draftWorksIn()}<MAgentWorksIn
						{options}
						selected={chosen}
						onChange={(names) => void changeWorksIn(names)}
						onGrant={grant}
					/>{/snippet}
			</NativeChat>
		</div>
	</div>
	{#if active && !keyboardOpen}<div
			class="shrink-0"
			style:height="env(safe-area-inset-bottom)"
		></div>{/if}
</div>
<MSheet open={history} title="Sessions" onClose={() => (history = false)}>
	<button
		type="button"
		class="mx-4 flex min-h-11 items-center gap-2 rounded-lg border border-m-edge px-3 font-semibold text-m-frost"
		onclick={() => open(null)}><Plus size={18} />New session</button
	>
	{#if !sessions.length}<p class="px-5 py-6 text-[15px] text-m-dim">No sessions yet.</p>{/if}
	<div class="mx-4 mt-3 overflow-hidden rounded-xl bg-m-surface">
		{#each sessions as session (session.id)}
			<button
				type="button"
				class="flex min-h-14 w-full items-center gap-3 border-b border-m-edge/50 px-3 py-2 text-left last:border-0"
				onclick={() => open(session.id)}
			>
				<span class="min-w-0 flex-1"
					><span class="block truncate font-semibold">{session.title || 'New session'}</span><span
						class="block truncate text-[13px] text-m-dim"
						>{session.worksIn.length ? session.worksIn.map(labelOf).join(', ') : 'Chat only'}</span
					></span
				>
				{#if session.asks}<span class="shrink-0 text-[13px] text-m-warn">Needs answer</span
					>{:else if session.busy}<span class="shrink-0 text-[13px] text-m-frost">Working</span
					>{/if}
			</button>
		{/each}
	</div>
</MSheet>
{#if granting && access}<BrainAccessDialog
		{access}
		container={granting}
		onClose={() => (granting = undefined)}
	/>{/if}

<style>
	/* iOS may pan the visual viewport as well as shrink it on focus. */
	.brimi-docked {
		position: fixed;
		inset-inline: 0;
		top: var(--visual-viewport-top, 0px);
		padding-left: env(safe-area-inset-left);
		padding-right: env(safe-area-inset-right);
	}
</style>

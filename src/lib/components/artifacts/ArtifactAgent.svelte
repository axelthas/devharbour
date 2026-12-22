<script lang="ts">
	import { onMount } from 'svelte';
	import { Bot, Check, Circle, Shield, Sparkles, X } from 'lucide-svelte';
	import BrainActivity from '$lib/components/BrainActivity.svelte';
	import NativeChat, {
		type AgentSpec,
		type EditorChatProgress
	} from '$lib/components/NativeChat.svelte';
	import { useBrainAccess } from '$lib/brainAccess.svelte';
	import { btn, iconBtn, segment, segments } from '$lib/artifactUi';
	import PaneSplitter from './PaneSplitter.svelte';
	import { artifactPanes } from '$lib/artifactPanes.svelte';

	interface Props {
		id: string;
		kind: 'page' | 'webapp';
		/** The branch of a web app that this conversation edits. */
		branch?: string;
		/** The container of that branch, for the activity list. */
		runner?: string;
		name: string;
		editable: boolean;
		initialActivity?: boolean;
		pageAgent?: { name: string; goal?: string };
		onAccess?: () => void;
		onClose: () => void;
		onSettled: () => void;
		onBusy: (busy: boolean) => void;
	}
	let {
		id,
		kind,
		branch,
		runner,
		name,
		editable,
		initialActivity = false,
		pageAgent,
		onAccess,
		onClose,
		onSettled,
		onBusy
	}: Props = $props();
	const access = useBrainAccess();
	const grant = $derived(
		access?.status?.grants.find(
			(entry) =>
				entry.artifactId === id &&
				(!branch || !entry.artifactBranch || entry.artifactBranch === branch)
		)
	);
	const external = $derived(Boolean(grant && grant.artifactAgent !== 'Brimi'));
	let selection = $state<'chat' | 'activity'>();
	const tab = $derived(
		external || !editable ? 'activity' : (selection ?? (initialActivity ? 'activity' : 'chat'))
	);
	let session = $state<string | null>(null);
	let loading = $state(true);
	let problem = $state('');
	let progress = $state<EditorChatProgress>({ busy: false, steps: [] });
	let spec = $state<AgentSpec>({
		worksIn: [],
		agent: 'build',
		tools: { devharbour: 'allow', openwork: 'off', web: 'off' }
	});
	const current = $derived(
		progress.steps.findLast((step) => ['running', 'pending', 'starting'].includes(step.status))
	);

	onMount(() => {
		const controller = new AbortController();
		if (!editable) {
			loading = false;
			return;
		}
		void fetch(
			`/api/ai/chat?${new URLSearchParams({ action: 'artifactSession', artifact: id, kind, ...(branch ? { branch } : {}) })}`,
			{ signal: controller.signal, cache: 'no-store' }
		)
			.then(async (response) => {
				if (!response.ok) throw new Error('Could not open the Brimi conversation.');
				return (await response.json()) as { session: string | null };
			})
			.then((data) => {
				session = data.session;
			})
			.catch(() => {
				if (!controller.signal.aborted)
					problem = 'Brimi is unavailable. Reopen this panel to retry.';
			})
			.finally(() => {
				if (!controller.signal.aborted) loading = false;
			});
		return () => controller.abort();
	});

	/** Refresh the artifact after a turn ends or an already-completed turn reconnects. */
	function handleProgress(next: EditorChatProgress) {
		const settled = !next.busy && (progress.busy || next.steps.length > progress.steps.length);
		progress = next;
		onBusy(next.busy);
		if (settled) onSettled();
	}
</script>

<aside
	id="artifact-agent"
	style:--pane-width={`${artifactPanes.widths.agent}px`}
	class="flex min-h-0 w-full flex-col border-b border-[#d8dee9] bg-[#eceff4] @3xl/artifact-editor:w-(--pane-width) @3xl/artifact-editor:max-w-[45%] @3xl/artifact-editor:shrink-0 @3xl/artifact-editor:border-b-0 dark:border-[#434c5e] dark:bg-[#2e3440]"
	aria-label="Artifact agent"
>
	<header class="space-y-2 border-b border-[#d8dee9] px-4 py-3 dark:border-[#434c5e]">
		<div class="flex items-center gap-2">
			{#if external}<Bot size={17} />{:else}<Sparkles
					size={17}
					class="text-[#86587f] dark:text-[#b48ead]"
				/>{/if}
			<div class="min-w-0 flex-1">
				<h3 class="text-sm font-semibold">
					{external ? (grant?.artifactAgentName ?? 'External agent') : 'Brimi'}
				</h3>
				<p class="text-xs opacity-80">
					{external
						? 'Via MCP · talk to the agent where you started it'
						: 'Works on this artifact only'}
				</p>
			</div>
			{#if onAccess}<button
					type="button"
					class={iconBtn}
					aria-label="Review agent access"
					title="Review agent access"
					onclick={onAccess}><Shield size={16} /></button
				>{/if}
			<button type="button" class={iconBtn} aria-label="Hide agent panel" onclick={onClose}
				><X size={16} /></button
			>
		</div>
		{#if !external}
			<p class="text-sm">
				<strong class="font-medium">{progress.goal ? 'Goal' : 'Request'}</strong>
				{progress.goal ?? progress.request ?? 'Ask Brimi to make a change.'}
			</p>
			{#if progress.busy}<p class="text-sm text-[#86587f] dark:text-[#b48ead]" role="status">
					Working on {current?.label ?? 'the current request'}
				</p>{/if}
		{/if}
	</header>
	<div class="border-b border-[#d8dee9] px-3 py-2 dark:border-[#434c5e]">
		<div class={segments} role="group" aria-label="Agent panel view">
			{#if !external && editable}<button
					type="button"
					class={segment}
					aria-pressed={tab === 'chat'}
					onclick={() => (selection = 'chat')}>Chat</button
				>{/if}
			<button
				type="button"
				class={segment}
				aria-pressed={tab === 'activity'}
				onclick={() => (selection = 'activity')}>Activity</button
			>
		</div>
	</div>
	{#if loading && !external}<p class="p-4 text-sm">Loading Brimi…</p>{/if}
	{#if problem && !external}<p class="p-4 text-sm" role="alert">{problem}</p>{/if}
	{#if !loading && !problem && editable && !external}
		<div class="relative min-h-0 flex-1" hidden={tab !== 'chat'} inert={tab !== 'chat'}>
			<NativeChat
				{session}
				visible={tab === 'chat'}
				{spec}
				placeholder={`Ask Brimi to change ${name}`}
				artifactEditor={{ id, kind, ...(branch ? { branch } : {}) }}
				containerOf={() => undefined}
				onSpec={(patch) => (spec = { ...spec, ...patch })}
				onCreated={(value) => (session = value)}
				onChanged={() => {}}
				onEditorProgress={handleProgress}
			>
				{#snippet start(suggest)}<div class="p-4 text-sm">
						<p>Describe a change. Brimi leaves the result in the working copy for review.</p>
						<button
							class={`${btn} mt-2`}
							type="button"
							onclick={() =>
								suggest('Make the interface easier to use. Keep the current features.')}
							>Suggest a usability improvement</button
						>
					</div>{/snippet}
			</NativeChat>
		</div>
	{/if}
	{#if tab === 'activity'}
		<div class="min-h-0 flex-1 overflow-auto p-3">
			{#if pageAgent}
				<section
					class="mb-3 rounded-lg border border-[#d8dee9] p-3 text-sm dark:border-[#434c5e]"
					aria-label="MCP Page edit"
				>
					<p class="font-semibold">{pageAgent.name} · via MCP</p>
					<p>{pageAgent.goal ? `Goal: ${pageAgent.goal}` : 'No overall goal reported.'}</p>
					<p class="mt-2 flex items-center gap-2">
						<Check size={14} /> Staged Page changes for review
					</p>
				</section>
			{/if}
			{#if runner && access}
				<BrainActivity
					{access}
					containerName={runner}
					onOpenTerminal={(execution) => access.reveal(execution)}
					compact
				/>
			{:else if progress.steps.length}
				<ol class="space-y-3 border-l border-[#d8dee9] pl-3 text-sm dark:border-[#434c5e]">
					{#each progress.steps as step (step.id)}
						<li class="flex items-start gap-2">
							{#if step.status === 'completed'}<Check size={15} />{:else}<Circle
									size={14}
									class={step === current
										? 'text-[#ebcb8b] motion-safe:animate-pulse'
										: 'opacity-60'}
								/>{/if}
							<div>
								{step.label}
								<p class="text-xs opacity-75">{step.status}</p>
							</div>
						</li>
					{/each}
				</ol>
			{:else if !pageAgent}<p class="p-2 text-sm opacity-80">No agent activity yet.</p>{/if}
		</div>
	{/if}
</aside>
<PaneSplitter pane="agent" controls="artifact-agent" side="left" label="Resize the Brimi pane" />

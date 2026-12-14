<!--
	Session panel of the Agent: usage (context, cost, tokens, time), tool access per source and the
	HTML artifacts of the session. Tool changes go to the bridge, which rebuilds the session rules.
-->
<script lang="ts">
	import { Box, FileCode2, Globe, Lock, Plug, X } from 'lucide-svelte';
	import {
		compactCount,
		contextUsed,
		tokenTotal,
		usd,
		type AgentTools,
		type ArtifactEntry,
		type ChatMessage,
		type TokenUsage,
		type ToolAccess
	} from '$lib/chatTypes';

	interface Props {
		/** Raw assistant and user messages, oldest first */
		messages: ChatMessage[];
		tools: AgentTools;
		cost?: number;
		tokens?: TokenUsage;
		/** Context window of the session model, when known */
		context?: number;
		artifacts: ArtifactEntry[];
		/** True before the first send: usage and artifacts are empty */
		draft: boolean;
		disabled?: boolean;
		embedded?: boolean;
		onTools: (next: AgentTools) => void;
		onOpenArtifact: (path: string) => void;
		onClose: () => void;
	}
	let {
		messages,
		tools,
		cost,
		tokens,
		context,
		artifacts,
		draft,
		disabled = false,
		embedded = false,
		onTools,
		onOpenArtifact,
		onClose
	}: Props = $props();

	const SOURCES = [
		{ key: 'devharbour', label: 'DevHarbour MCP', detail: 'Containers in Works in', icon: Box },
		{
			key: 'openwork',
			label: 'OpenWork Gateway',
			detail: 'GitLab, Jama, Google Workspace',
			icon: Plug
		},
		{ key: 'web', label: 'Web', detail: 'websearch, webfetch', icon: Globe }
	] as const;
	const CHOICES: { value: ToolAccess; label: string }[] = [
		{ value: 'ask', label: 'Ask' },
		{ value: 'allow', label: 'Allow' },
		{ value: 'off', label: 'Off' }
	];

	const replies = $derived(messages.filter((m) => m.type === 'assistant'));
	const usage = $derived.by(() => {
		let visibleCost = 0;
		const t = { input: 0, output: 0, reasoning: 0, read: 0, write: 0 };
		for (const m of replies) {
			visibleCost += m.cost ?? 0;
			t.input += m.tokens?.input ?? 0;
			t.output += m.tokens?.output ?? 0;
			t.reasoning += m.tokens?.reasoning ?? 0;
			t.read += m.tokens?.cache?.read ?? 0;
			t.write += m.tokens?.cache?.write ?? 0;
		}
		if (tokens) {
			t.input = tokens.input ?? 0;
			t.output = tokens.output ?? 0;
			t.reasoning = tokens.reasoning ?? 0;
			t.read = tokens.cache?.read ?? 0;
			t.write = tokens.cache?.write ?? 0;
		}
		return { cost: cost ?? visibleCost, ...t, total: tokenTotal(t) };
	});
	const turns = $derived(messages.filter((m) => m.type === 'user').length);
	const busyTime = $derived(
		replies.reduce((sum, m) => {
			const { created, completed } = m.time ?? {};
			return created && completed && completed > created ? sum + (completed - created) : sum;
		}, 0)
	);
	const used = $derived(contextUsed(messages));
	const share = $derived(context ? Math.min(1, used / context) : 0);

	/** Format milliseconds as 21 s or 3 m 5 s. */
	function seconds(ms: number): string {
		const s = Math.round(ms / 1000);
		return s < 60 ? `${s} s` : `${Math.floor(s / 60)} m ${s % 60} s`;
	}
	/** Format an artifact time relative to now. */
	function ago(at: number): string {
		const minutes = Math.round((Date.now() - at) / 60000);
		if (minutes < 1) return 'now';
		if (minutes < 60) return `${minutes} min ago`;
		return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	}
</script>

<aside
	class="flex shrink-0 flex-col text-sm {embedded
		? 'w-full'
		: 'h-full w-80 overflow-y-auto border-l border-[#d8dee9] bg-[#f8f9fb] dark:border-[#434c5e] dark:bg-[#2e3440]'}"
	aria-label="Session"
>
	<header
		class="flex h-11 shrink-0 items-center justify-between border-b border-[#d8dee9] px-4 dark:border-[#434c5e]"
	>
		<h2 class="font-semibold">Session</h2>
		<button
			type="button"
			class="grid size-7 place-items-center rounded-md hover:bg-[#88c0d0]/15"
			aria-label="Close the session panel"
			onclick={onClose}><X size={15} /></button
		>
	</header>

	<section
		class="space-y-3 border-b border-[#d8dee9] px-4 py-4 dark:border-[#434c5e]"
		aria-label="Usage"
	>
		{#if draft}
			<p class="opacity-70">Usage shows after the first reply.</p>
		{:else}
			<div>
				<div class="flex justify-between tabular-nums">
					<span class="opacity-70">Context</span>
					<span
						>{compactCount(used)}{#if context}
							/ {compactCount(context)} · {(share * 100).toFixed(1)} %{/if}</span
					>
				</div>
				{#if context}
					<div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#d8dee9] dark:bg-[#434c5e]">
						<div
							class="h-full rounded-full transition-[width] duration-500 {share > 0.8
								? 'bg-[#d08770]'
								: 'bg-[#88c0d0]'}"
							style:width="{Math.max(share * 100, used ? 1 : 0)}%"
						></div>
					</div>
				{/if}
			</div>
			<dl class="grid grid-cols-3 gap-2 tabular-nums">
				<div>
					<dt class="text-xs opacity-60">Cost</dt>
					<dd class="text-lg font-semibold">{usd(usage.cost)}</dd>
				</div>
				<div>
					<dt class="text-xs opacity-60">Tokens</dt>
					<dd class="text-lg font-semibold">{compactCount(usage.total)}</dd>
				</div>
				<div>
					<dt class="text-xs opacity-60">Time</dt>
					<dd class="text-lg font-semibold">{seconds(busyTime)}</dd>
				</div>
			</dl>
			<dl class="space-y-1 tabular-nums">
				{#each [['Input', usage.input], ['Output', usage.output], ['Reasoning', usage.reasoning], ['Cache read', usage.read], ['Cache write', usage.write]] as [label, value] (label)}
					{#if value || label === 'Input' || label === 'Output'}
						<div class="flex justify-between">
							<dt class="opacity-70">{label}</dt>
							<dd>{compactCount(Number(value))}</dd>
						</div>
					{/if}
				{/each}
				<div class="flex justify-between">
					<dt class="opacity-70">Turns</dt>
					<dd>{turns}</dd>
				</div>
			</dl>
		{/if}
	</section>

	<section
		class="space-y-3 border-b border-[#d8dee9] px-4 py-4 dark:border-[#434c5e]"
		aria-label="Tools in this session"
	>
		<h3 class="font-semibold">Tools in this session</h3>
		{#each SOURCES as source (source.key)}
			{@const Icon = source.icon}
			<div>
				<div class="flex items-start gap-2.5">
					<span
						class="grid size-7 shrink-0 place-items-center rounded-full bg-[#88c0d0]/15 text-[#5e81ac] dark:text-[#88c0d0]"
						><Icon size={14} /></span
					>
					<div class="min-w-0">
						<div class="font-medium">{source.label}</div>
						<div class="truncate text-xs opacity-60">{source.detail}</div>
					</div>
				</div>
				<div
					class="mt-2 grid grid-cols-3 rounded-lg bg-[#e5e9f0] p-0.5 dark:bg-[#3b4252]"
					role="radiogroup"
					aria-label="{source.label} access"
				>
					{#each CHOICES as choice (choice.value)}
						<button
							type="button"
							role="radio"
							aria-checked={tools[source.key] === choice.value}
							class="h-7 rounded-md text-xs font-medium transition active:scale-95 disabled:opacity-50 {tools[
								source.key
							] === choice.value
								? 'bg-white shadow-[0_1px_2px_#0002] dark:bg-[#4c566a]'
								: 'opacity-70 hover:opacity-100'}"
							{disabled}
							onclick={() => {
								if (tools[source.key] !== choice.value)
									onTools({ ...tools, [source.key]: choice.value });
							}}>{choice.label}</button
						>
					{/each}
				</div>
			</div>
		{/each}
		<p class="flex gap-2 text-xs leading-5 opacity-70">
			<Lock size={13} class="mt-0.5 shrink-0" />Local shell and file edits are off. Prototypes can
			write only to the artifacts/ folder of the session.
		</p>
	</section>

	<section class="space-y-2 px-4 py-4" aria-label="Artifacts">
		<h3 class="font-semibold">Artifacts</h3>
		{#each artifacts as artifact (artifact.path)}
			<button
				type="button"
				class="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-[#88c0d0]/15 active:scale-[0.98]"
				onclick={() => onOpenArtifact(artifact.path)}
			>
				<FileCode2 size={15} class="shrink-0 text-[#a3be8c]" />
				<span class="min-w-0 flex-1 truncate">{artifact.name}</span>
				<span class="text-xs tabular-nums opacity-60">{ago(artifact.updated)}</span>
			</button>
		{:else}
			<p class="text-xs leading-5 opacity-60">Ask for a prototype, chart or page. It opens here.</p>
		{/each}
	</section>
</aside>

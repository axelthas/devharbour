<!--
	A new session starts with where it may work. It runs in an empty folder and reaches code only
	in the chosen containers, through DevHarbour MCP and the operator's grants.
-->
<script lang="ts">
	import { Bot, Box, Check } from 'lucide-svelte';
	import type { AgentContainer } from '$lib/chatTypes';

	interface Props {
		options: AgentContainer[];
		selected: string[];
		onChange: (names: string[]) => void;
		onGrant: (name: string) => void;
		onSuggest: (text: string) => void;
	}
	let { options, selected, onChange, onGrant, onSuggest }: Props = $props();
	const first = $derived(options.find((o) => o.name === selected[0]));
	const ungranted = $derived(options.filter((o) => selected.includes(o.name) && !o.left));
	const suggestions = $derived(
		first
			? [
					`Run the tests in ${first.label} and tell me what fails`,
					`What changed on the current branch of ${first.label}?`,
					`Find TODO comments that block a release in ${first.label}`
				]
			: [
					'Draft a short design note on a topic I give you',
					'Explain how DevHarbour grants limit what you can do'
				]
	);
</script>

<div class="mx-auto max-w-3xl px-6 pt-8 pb-8">
	<span class="grid size-12 place-items-center rounded-2xl bg-[#b48ead]/20"
		><Bot size={24} class="text-[#b48ead]" /></span
	>
	<h2 class="mt-5 text-3xl font-semibold tracking-tight">Where should it work?</h2>
	<p class="mt-2 max-w-xl leading-7 opacity-80">
		This session starts in an empty folder. It reaches code only in the containers you choose here,
		through DevHarbour MCP and your grants.
	</p>
	{#if options.length}
		<div class="mt-6 grid gap-2 sm:grid-cols-2">
			{#each options as option (option.name)}
				{@const on = selected.includes(option.name)}
				<button
					type="button"
					aria-pressed={on}
					class="flex items-center gap-3 rounded-xl border p-3 text-left transition active:scale-[0.99] {on
						? 'border-[#88c0d0] bg-[#88c0d0]/15'
						: 'border-[#d8dee9] hover:bg-[#88c0d0]/10 dark:border-[#434c5e]'}"
					onclick={() =>
						onChange(on ? selected.filter((n) => n !== option.name) : [...selected, option.name])}
				>
					<span
						class="grid size-9 shrink-0 place-items-center rounded-lg {on
							? 'bg-[#88c0d0] text-[#2e3440]'
							: 'bg-[#e5e9f0] text-[#81a1c1] dark:bg-[#2e3440]'}"
					>
						{#if on}<Check size={16} />{:else}<Box size={16} />{/if}
					</span>
					<span class="min-w-0 flex-1">
						<span class="block truncate font-medium">{option.label}</span>
						<span class="block truncate font-mono text-xs opacity-70">{option.name}</span>
					</span>
					<span
						class="shrink-0 text-xs tabular-nums {option.left ? 'opacity-70' : 'text-[#d08770]'}"
						>{option.left ? `${option.left} left` : 'Not granted'}</span
					>
				</button>
			{/each}
		</div>
	{:else}
		<p
			class="mt-6 rounded-xl border border-dashed border-[#d8dee9] p-4 text-sm opacity-80 dark:border-[#434c5e]"
		>
			No container is running. Start a devcontainer, or use this session as a plain conversation.
		</p>
	{/if}
	{#if ungranted.length}
		<div
			class="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-[#ebcb8b]/20 px-4 py-3 text-sm"
		>
			<span class="min-w-0 flex-1"
				>OpenCode can use only granted containers. Brain and the Agent share the grant.</span
			>
			{#each ungranted as option (option.name)}
				<button
					type="button"
					class="h-8 rounded-lg bg-[#ebcb8b]/40 px-3 font-medium hover:bg-[#ebcb8b]/60"
					onclick={() => onGrant(option.name)}>Grant {option.label}</button
				>
			{/each}
		</div>
	{/if}
	<div class="mt-8 text-sm opacity-70">Try</div>
	<div class="mt-2 flex flex-col items-start gap-2">
		{#each suggestions as text (text)}
			<button
				type="button"
				class="rounded-xl border border-[#d8dee9] px-4 py-2.5 text-left text-sm hover:bg-[#88c0d0]/10 dark:border-[#434c5e]"
				onclick={() => onSuggest(text)}>{text}</button
			>
		{/each}
	</div>
</div>

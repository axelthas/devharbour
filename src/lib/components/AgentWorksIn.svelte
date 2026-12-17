<!-- The containers a session works in. Each needs a DevHarbour grant, which Brain shares. -->
<script lang="ts">
	import { Box, Plus, X } from 'lucide-svelte';
	import type { AgentContainer } from '$lib/chatTypes';

	interface Props {
		selected: string[];
		options: AgentContainer[];
		onChange: (names: string[]) => void;
		onGrant: (name: string) => void;
		inComposer?: boolean;
	}
	let { selected, options, onChange, onGrant, inComposer = false }: Props = $props();
	let adding = $state(false);
	const rest = $derived(options.filter((o) => !selected.includes(o.name)));
	const optionOf = (name: string) => options.find((o) => o.name === name);
</script>

<div class="flex min-w-0 items-center gap-1.5" class:flex-wrap={inComposer} data-works-in>
	<span class="hidden shrink-0 text-sm opacity-70 lg:inline">Works in</span>
	{#each selected as name (name)}
		{@const option = optionOf(name)}
		<span
			class="flex h-7 shrink-0 items-center gap-1.5 rounded-full border pr-1 pl-2.5 text-sm {option?.left
				? 'border-[#d8dee9] dark:border-[#4c566a]'
				: 'border-[#ebcb8b]/70 bg-[#ebcb8b]/15'}"
			title={name}
		>
			<Box size={14} class="text-[#81a1c1]" /><span class="max-w-36 truncate"
				>{option?.label ?? name}</span
			>
			{#if option?.left}<span class="text-xs tabular-nums opacity-70">{option.left}</span>
			{:else if option}<button
					type="button"
					class="rounded-full bg-[#ebcb8b]/30 px-2 text-xs hover:bg-[#ebcb8b]/50"
					onclick={() => onGrant(name)}>Grant</button
				>
			{:else}<span class="text-xs opacity-70">not running</span>{/if}
			<button
				type="button"
				class="grid size-5 place-items-center rounded-full opacity-70 hover:bg-[#88c0d0]/20 hover:opacity-100"
				aria-label="Remove {option?.label ?? name}"
				onclick={() => onChange(selected.filter((n) => n !== name))}><X size={12} /></button
			>
		</span>
	{/each}
	{#if rest.length}
		<div class="relative">
			<button
				type="button"
				class="flex h-7 items-center gap-1 rounded-full border border-dashed border-[#d8dee9] px-2.5 text-sm hover:bg-[#88c0d0]/15 dark:border-[#4c566a]"
				aria-expanded={adding}
				aria-label={inComposer ? 'Choose containers' : undefined}
				onclick={() => (adding = !adding)}
			>
				<Plus size={14} />{selected.length ? '' : inComposer ? 'Chat only' : 'Add container'}
			</button>
			{#if adding}
				<div
					role="menu"
					class="absolute z-30 max-h-56 w-64 overflow-auto {inComposer
						? 'bottom-9 left-0'
						: 'top-9 right-0'} rounded-xl border border-[#d8dee9] bg-[#eceff4] p-1 text-sm shadow-[0_1px_2px_#0003,0_16px_40px_#0004] dark:border-[#4c566a] dark:bg-[#3b4252]"
				>
					<div class="px-2.5 py-1.5 text-xs opacity-70">Running containers</div>
					{#each rest as option (option.name)}
						<button
							type="button"
							role="menuitem"
							class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[#88c0d0]/15"
							onclick={() => {
								adding = false;
								onChange([...selected, option.name]);
							}}
						>
							<Box size={15} class="text-[#81a1c1]" /><span class="min-w-0 flex-1 truncate"
								>{option.label}</span
							>
							<span class="shrink-0 text-xs opacity-70">{option.left ?? 'needs grant'}</span>
						</button>
					{/each}
				</div>
			{/if}
		</div>
	{:else if inComposer && selected.length === 0}
		<span class="text-sm opacity-70">Chat only</span>
	{/if}
</div>

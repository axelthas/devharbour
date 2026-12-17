<!-- A mobile Works in picker. Grant opens the existing reviewed Brain access flow. -->
<script lang="ts">
	import { Box, Check, ChevronDown } from 'lucide-svelte';
	import type { AgentContainer } from '$lib/chatTypes';
	import MSheet from './MSheet.svelte';

	let {
		selected,
		options,
		onChange,
		onGrant
	}: {
		selected: string[];
		options: AgentContainer[];
		onChange: (names: string[]) => void;
		onGrant: (name: string) => void;
	} = $props();
	let open = $state(false);
	const first = $derived(options.find((option) => option.name === selected[0]));
	const pending = $derived(
		selected.some((name) => !options.find((option) => option.name === name)?.left)
	);
	/** Toggle selection without granting access automatically. */
	function toggle(name: string) {
		onChange(
			selected.includes(name) ? selected.filter((item) => item !== name) : [...selected, name]
		);
	}
</script>

<button
	type="button"
	class="flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg border border-m-edge px-2 text-[14px]"
	aria-label="Choose containers"
	onclick={() => (open = true)}
>
	{#if selected.length}<span
			class="size-2 shrink-0 rounded-full {pending ? 'bg-m-warn' : 'bg-m-run'}"
		></span>{:else}<Box size={15} class="shrink-0" />{/if}
	<span class="max-w-28 truncate"
		>{selected.length ? (first?.label ?? selected[0]) : 'Chat only'}{selected.length > 1
			? ` +${selected.length - 1}`
			: ''}</span
	><ChevronDown size={14} class="shrink-0" />
</button>
<MSheet {open} title="Works in" onClose={() => (open = false)}>
	<p class="px-5 pb-3 text-[14px] text-m-dim">
		Brimi can use only containers with an active grant.
	</p>
	{#if !options.length}<p class="px-5 py-6 text-[15px] text-m-dim">No running containers.</p>{/if}
	<div class="mx-4 overflow-hidden rounded-xl bg-m-surface">
		{#each options as option (option.name)}
			<div class="flex min-h-14 items-center gap-2 border-b border-m-edge/50 px-3 last:border-0">
				<button
					type="button"
					class="flex min-h-14 min-w-0 flex-1 items-center gap-3 text-left"
					aria-pressed={selected.includes(option.name)}
					onclick={() => toggle(option.name)}
				>
					<span
						class="grid size-6 shrink-0 place-items-center rounded-full border-2 {selected.includes(
							option.name
						)
							? 'border-m-frost bg-m-frost text-m-screen'
							: 'border-m-edge'}"
						>{#if selected.includes(option.name)}<Check size={16} />{/if}</span
					>
					<span class="min-w-0"
						><span class="block truncate font-semibold">{option.label}</span><span
							class="block truncate font-mono text-[12px] text-m-dim">{option.name}</span
						></span
					>
				</button>
				{#if option.left}<span class="shrink-0 text-[13px] text-m-dim">{option.left} left</span
					>{:else}<button
						type="button"
						class="min-h-11 shrink-0 rounded-lg px-3 text-[14px] font-semibold text-m-warn"
						onclick={() => {
							open = false;
							onGrant(option.name);
						}}>Review grant</button
					>{/if}
			</div>
		{/each}
	</div>
</MSheet>

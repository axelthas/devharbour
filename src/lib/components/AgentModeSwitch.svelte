<!-- OpenCode's two primary agents: Build changes things as you allow; Plan reads and proposes. -->
<script lang="ts">
	import { ClipboardList, Hammer } from 'lucide-svelte';
	import type { AgentMode } from '$lib/chatTypes';

	let {
		mode,
		disabled = false,
		mobile = false,
		onChange
	}: {
		mode: AgentMode;
		disabled?: boolean;
		mobile?: boolean;
		onChange: (mode: AgentMode) => void;
	} = $props();
	const modes = [
		{
			id: 'build',
			label: 'Build',
			icon: Hammer,
			title: 'Can run commands in Works in, as you allow'
		},
		{
			id: 'plan',
			label: 'Plan',
			icon: ClipboardList,
			title: 'Reads and proposes. Changes nothing.'
		}
	] as const;
</script>

<div
	class="flex gap-0.5 rounded-lg bg-[#e5e9f0] p-0.5 dark:bg-[#2e3440]"
	role="radiogroup"
	aria-label="Agent"
>
	{#each modes as m (m.id)}
		<button
			type="button"
			role="radio"
			aria-checked={mode === m.id}
			title={m.title}
			{disabled}
			class="flex {mobile
				? 'min-h-11'
				: 'h-7'} items-center gap-1.5 rounded-md px-2 text-sm transition {mode === m.id
				? 'bg-white font-medium shadow-[0_1px_2px_#0002] dark:bg-[#434c5e]'
				: 'opacity-70 hover:opacity-100'}"
			onclick={() => onChange(m.id)}
		>
			<m.icon size={14} />{m.label}
		</button>
	{/each}
</div>

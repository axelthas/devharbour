<script lang="ts">
	/** A one-message banner in a guided dialog: an icon, a bold title and a detail line. */
	import type { Snippet } from 'svelte';
	import type { Box } from 'lucide-svelte';
	import { tone as tones, type Tone } from './styles';

	interface Props {
		icon: typeof Box;
		tone: Tone;
		title: string;
		spin?: boolean;
		children?: Snippet;
	}

	let { icon: Icon, tone, title, spin = false, children }: Props = $props();
</script>

<div class="flex gap-3 rounded-lg border px-3 py-2.5 text-xs {tones[tone]}" role="status">
	<Icon size={16} class="mt-0.5 shrink-0 {spin ? 'animate-spin' : ''}" />
	<div class="min-w-0">
		<p class="font-semibold">{title}</p>
		{#if children}<div class="mt-0.5 text-[#4c566a] dark:text-[#d8dee9]/80">
				{@render children()}
			</div>{/if}
	</div>
</div>

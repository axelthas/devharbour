<!-- Suggested prompts for a new Brimi conversation. -->
<script lang="ts">
	import type { AgentContainer } from '$lib/chatTypes';
	let {
		options,
		selected,
		onSuggest
	}: {
		options: AgentContainer[];
		selected: string[];
		onSuggest: (text: string) => void;
	} = $props();
	const first = $derived(options.find((o) => o.name === selected[0]));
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

<div class="mt-5 flex flex-wrap justify-center gap-2">
	{#each suggestions as text (text)}
		<button
			type="button"
			class="rounded-full border border-[#d8dee9] px-4 py-2.5 text-left text-sm hover:bg-[#88c0d0]/10 dark:border-[#434c5e]"
			onclick={() => onSuggest(text)}>{text}</button
		>
	{/each}
</div>

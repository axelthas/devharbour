<script module lang="ts">
	export type InspectorSection = 'details' | 'versions' | 'networks';
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { X } from 'lucide-svelte';
	import { iconBtn, segment, segments } from '$lib/artifactUi';

	interface Props {
		section: InspectorSection;
		onSection: (section: InspectorSection) => void;
		onClose: () => void;
		details: Snippet;
		versions: Snippet;
		networks?: Snippet;
	}
	let { section, onSection, onClose, details, versions, networks }: Props = $props();
	const sections = $derived([
		{ id: 'details' as const, label: 'Details', content: details },
		{ id: 'versions' as const, label: 'Versions', content: versions },
		...(networks ? [{ id: 'networks' as const, label: 'Networks', content: networks }] : [])
	]);
	const active = $derived(sections.find((item) => item.id === section) ?? sections[0]);
</script>

<aside
	id="artifact-inspector"
	class="flex min-h-0 w-full flex-col border-t border-[#d8dee9] bg-[#eceff4] @3xl/artifact-editor:h-full @3xl/artifact-editor:w-96 @3xl/artifact-editor:shrink-0 @3xl/artifact-editor:border-t-0 @3xl/artifact-editor:border-l dark:border-[#434c5e] dark:bg-[#2e3440]"
	aria-label="Artifact Inspector"
>
	<div
		class="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#d8dee9] px-2 dark:border-[#434c5e]"
	>
		<div class={segments} role="group" aria-label="Inspector sections">
			{#each sections as item (item.id)}
				<button
					type="button"
					class={segment}
					aria-pressed={active.id === item.id}
					onclick={() => onSection(item.id)}>{item.label}</button
				>
			{/each}
		</div>
		<button
			type="button"
			class={iconBtn}
			aria-label="Close Inspector"
			title="Close Inspector"
			onclick={onClose}><X size={16} /></button
		>
	</div>
	<div class="min-h-0 flex-1 overflow-auto">
		{#key active.id}
			{@render active.content()}
		{/key}
	</div>
</aside>

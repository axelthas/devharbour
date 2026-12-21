<script lang="ts">
	import { GitCommitHorizontal, Store, Tag } from 'lucide-svelte';
	import type { Snippet } from 'svelte';
	import type { PublishedRelease } from '$lib/artifactRelease';

	interface Props {
		release: PublishedRelease;
		commit: string;
		onVersions: (tag?: string) => void;
		children?: Snippet;
	}
	let { release, commit, onVersions, children }: Props = $props();
	const MARKETPLACE = {
		listed: 'Listed in Marketplace',
		saved: 'Saved, not in Marketplace',
		installed: 'Installed from Marketplace',
		none: 'Not in Marketplace'
	} as const;
</script>

<section
	class="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-[#d8dee9] px-3 py-2 text-xs dark:border-[#434c5e]"
	aria-label="Published version"
>
	<span class="flex items-center gap-1.5"
		><Tag size={13} class="opacity-70" /><span class="opacity-70">Version</span>
		<button
			type="button"
			class="rounded bg-[#88c0d0]/20 px-2 py-0.5 font-mono hover:bg-[#88c0d0]/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5e81ac]"
			onclick={() => onVersions(release.tag)}>{release.tag ?? 'No version'}</button
		></span
	>
	<span class="flex items-center gap-1.5"
		><GitCommitHorizontal size={13} class="opacity-70" /><span class="opacity-70">Commit</span>
		<code title={commit}>{commit.slice(0, 8)}</code></span
	>
	<span class="flex items-center gap-1.5"
		><Store size={13} class="opacity-70" /><span
			class={release.marketplace === 'listed' || release.marketplace === 'installed'
				? 'text-[#4c7a3d] dark:text-[#a3be8c]'
				: 'opacity-80'}>{MARKETPLACE[release.marketplace]}</span
		></span
	>
	{@render children?.()}
</section>

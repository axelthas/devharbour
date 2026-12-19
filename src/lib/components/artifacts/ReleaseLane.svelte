<script lang="ts">
	import { GitCommitHorizontal, Pencil, Store, Tag } from 'lucide-svelte';

	interface Props {
		changes: string;
		commit: string;
		saved?: string;
		published?: string;
		onVersions: () => void;
	}
	let { changes, commit, saved, published, onVersions }: Props = $props();
	const stages = $derived([
		{ label: 'Changes', icon: Pencil, value: changes, hint: 'Working copy · local to DevHarbour' },
		{
			label: 'Commits',
			icon: GitCommitHorizontal,
			value: commit.slice(0, 8),
			hint: 'Committed history'
		},
		{ label: 'Versions', icon: Tag, value: saved ?? 'No saved version', hint: 'Saved in GitLab' },
		{
			label: 'Marketplace',
			icon: Store,
			value: published ? `marketplace/${published}` : 'Not published',
			hint: 'Visible in Marketplace'
		}
	]);
</script>

<ol
	class="grid shrink-0 grid-cols-2 border-b border-[#d8dee9] text-xs sm:grid-cols-4 dark:border-[#434c5e]"
	aria-label="Artifact release workflow"
>
	{#each stages as stage (stage.label)}
		<li class="min-w-0 border-r border-[#d8dee9] px-3 py-2 dark:border-[#434c5e]">
			<p class="flex items-center gap-1.5 font-semibold tracking-wide uppercase">
				<stage.icon size={13} />{stage.label}
			</p>
			{#if stage.label === 'Versions' || stage.label === 'Marketplace'}
				<button
					class="my-1 max-w-full truncate rounded bg-[#88c0d0]/20 px-2 py-0.5 font-mono hover:bg-[#88c0d0]/40"
					type="button"
					onclick={onVersions}>{stage.value}</button
				>
			{:else}<p class="my-1 truncate font-mono" title={stage.value}>{stage.value}</p>{/if}
			<p class="truncate opacity-80">{stage.hint}</p>
		</li>
	{/each}
</ol>

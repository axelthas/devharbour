<script lang="ts">
	import { GitCommitHorizontal, Pencil, Store, Tag } from 'lucide-svelte';
	import {
		artifactWorkflow,
		type InstalledRelease,
		type ReleaseVersion,
		type WorkingState
	} from '$lib/artifactRelease';

	interface Props {
		changes: string;
		working: WorkingState;
		commit: string;
		saved?: string;
		published?: string;
		versions?: Record<string, ReleaseVersion>;
		editable: boolean;
		connected: boolean;
		installed?: InstalledRelease;
		onVersions: (tag?: string) => void;
	}
	let {
		changes,
		working,
		commit,
		saved,
		published,
		versions,
		editable,
		connected,
		installed,
		onVersions
	}: Props = $props();
	let current = $derived(
		artifactWorkflow({ working, commit, versions, editable, connected, installed })
	);
	const stages = $derived([
		{ id: 'changes', label: 'Changes', icon: Pencil, value: changes, hint: 'Working copy · local' },
		{
			id: 'commits',
			label: 'Commits',
			icon: GitCommitHorizontal,
			value: commit.slice(0, 8),
			hint: 'Latest local commit'
		},
		{
			id: 'versions',
			label: 'Versions',
			icon: Tag,
			value: saved ?? installed?.tag ?? 'No tracked version',
			hint: !saved && installed ? 'Installed version' : 'Saved in GitLab'
		},
		{
			id: 'marketplace',
			label: 'Marketplace',
			icon: Store,
			value: published
				? `marketplace/${published}`
				: installed
					? `Installed from ${installed.tag}`
					: 'No recorded listing',
			hint: published
				? 'Latest recorded publication'
				: installed
					? 'Marketplace origin'
					: 'Publication history'
		}
	]);
</script>

<section
	class="shrink-0 border-b border-[#d8dee9] dark:border-[#434c5e]"
	aria-label="Artifact release workflow"
>
	<div
		class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-[#d8dee9] bg-[#eceff4] px-3 py-2 text-xs dark:border-[#434c5e] dark:bg-[#353d4b]"
		role="status"
	>
		<span class="font-semibold text-[#315568] dark:text-[#88c0d0]">Current: {current.title}</span>
		<span class="text-[#4c566a] dark:text-[#d8dee9]">{current.next}</span>
	</div>
	<ol class="grid grid-cols-2 text-xs sm:grid-cols-4">
		{#each stages as stage, index (stage.id)}
			<li
				aria-current={current.stage === stage.id ? 'step' : undefined}
				class={[
					'relative min-w-0 border-r border-[#d8dee9] px-3 py-2 dark:border-[#434c5e]',
					{ 'workflow-current': current.stage === stage.id }
				]}
			>
				<p
					class="flex min-w-0 flex-wrap items-center gap-1.5 font-semibold tracking-wide uppercase"
				>
					<span
						class="flex size-5 shrink-0 items-center justify-center rounded-full border border-current text-[10px] tabular-nums"
						>{index + 1}</span
					>
					<stage.icon size={13} />{stage.label}
					{#if current.stage === stage.id}<span
							class="ml-auto rounded bg-[#3b5f83] px-1.5 py-0.5 text-[10px] tracking-normal text-white"
							>Current</span
						>{/if}
				</p>
				{#if stage.id === 'versions' || stage.id === 'marketplace'}
					<button
						class="my-1 max-w-full truncate rounded bg-[#88c0d0]/20 px-2 py-0.5 font-mono hover:bg-[#88c0d0]/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5e81ac]"
						type="button"
						onclick={() =>
							onVersions(
								stage.id === 'versions' ? (saved ?? installed?.tag) : (published ?? installed?.tag)
							)}>{stage.value}</button
					>
				{:else}<p class="my-1 truncate font-mono" title={stage.value}>{stage.value}</p>{/if}
				<p class="truncate opacity-80">{stage.hint}</p>
			</li>
		{/each}
	</ol>
</section>

<style>
	.workflow-current {
		background: color-mix(in srgb, #88c0d0 17%, transparent);
		box-shadow: inset 0 -3px #5e81ac;
	}
</style>

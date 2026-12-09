<script lang="ts">
	/**
	 * The one New workspace control of Local Workspaces. Its menu offers an empty
	 * workspace (a folder name, created in place) and a complete solution with
	 * Dev Bootstrap (guided setup, or the install when the tool is missing).
	 */
	import { ChevronDown, Download, FolderPlus, Layers, Plus } from 'lucide-svelte';
	import NewWorkspaceForm from './NewWorkspaceForm.svelte';
	import { ui } from './guided/styles';

	interface Props {
		workspaceRoot: string;
		/** False when Dev Bootstrap is not installed; undefined while its status loads. */
		bootstrapInstalled?: boolean;
		/** False while guided setup cannot start; `guidedHint` gives the reason. */
		guidedReady?: boolean;
		guidedHint?: string;
		onCreated: (path: string) => Promise<void> | void;
		onGuided: () => void;
		onInstallBootstrap: () => void;
	}
	let {
		workspaceRoot,
		bootstrapInstalled,
		guidedReady = false,
		guidedHint = '',
		onCreated,
		onGuided,
		onInstallBootstrap
	}: Props = $props();

	let open = $state(false);
	let naming = $state(false);
	let root = $state<HTMLDivElement>();

	function close() {
		open = false;
		naming = false;
	}
	function outside(event: MouseEvent) {
		// The path, not `contains`: the clicked menu item is already removed when the name field shows.
		if (open && root && !event.composedPath().includes(root)) close();
	}
	function keys(event: KeyboardEvent) {
		if (event.key === 'Escape' && open) {
			event.stopPropagation();
			close();
		}
	}
	async function created(path: string) {
		close();
		await onCreated(path);
	}

	const item =
		'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[#e5e9f0] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-[#434c5e]';
	const icon = 'mt-0.5 shrink-0 text-[#5e81ac] dark:text-[#88c0d0]';
</script>

<svelte:window onclick={outside} />
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="relative ml-auto" bind:this={root} onkeydown={keys}>
	<button
		type="button"
		class={ui.primary}
		aria-haspopup="menu"
		aria-expanded={open}
		data-testid="new-workspace"
		onclick={() => (open ? close() : (open = true))}
	>
		<Plus size={12} />New workspace<ChevronDown size={12} />
	</button>
	{#if open}
		<div
			class="absolute top-full right-0 z-30 mt-1.5 w-80 rounded-xl border border-[#d8dee9] bg-white p-1.5 shadow-xl dark:border-[#4c566a] dark:bg-[#3b4252]"
			role={naming ? undefined : 'menu'}
		>
			{#if naming}
				<div class="px-2.5 py-2">
					<p class="mb-2 text-sm font-semibold {ui.text}">Empty workspace</p>
					<NewWorkspaceForm {workspaceRoot} compact onCreated={created} />
				</div>
			{:else}
				<button type="button" role="menuitem" class={item} onclick={() => (naming = true)}>
					<FolderPlus size={16} class={icon} />
					<span>
						<span class="block text-sm font-semibold {ui.text}">Empty workspace</span>
						<span class="block text-xs {ui.dim}"
							>Name a folder. Clone repositories into it with their Git URL.</span
						>
					</span>
				</button>
				{#if bootstrapInstalled}
					<button
						type="button"
						role="menuitem"
						class={item}
						disabled={!guidedReady}
						title={guidedHint}
						data-testid="guided-new"
						onclick={() => {
							close();
							onGuided();
						}}
					>
						<Layers size={16} class={icon} />
						<span>
							<span class="block text-sm font-semibold {ui.text}">Complete solution</span>
							<span class="block text-xs {ui.dim}"
								>{guidedReady || !guidedHint
									? 'Guided setup with Dev Bootstrap: every repository at the correct version.'
									: guidedHint}</span
							>
						</span>
					</button>
				{:else if bootstrapInstalled === false}
					<button
						type="button"
						role="menuitem"
						class={item}
						data-testid="install-open"
						onclick={() => {
							close();
							onInstallBootstrap();
						}}
					>
						<Download size={16} class={icon} />
						<span>
							<span class="block text-sm font-semibold {ui.text}">Install Dev Bootstrap</span>
							<span class="block text-xs {ui.dim}"
								>A setup tool that creates a workspace for a complete solution, with every
								repository at the correct version.</span
							>
						</span>
					</button>
				{/if}
			{/if}
		</div>
	{/if}
</div>

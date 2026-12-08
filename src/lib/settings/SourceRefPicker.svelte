<script lang="ts">
	/**
	 * Select the branch or tag of the DevHarbour repository for a local build.
	 * The menu lists the refs of the repository, filters them while the operator types,
	 * and accepts a typed ref (for example a commit) that is not in the list.
	 */
	import { resolve } from '$app/paths';
	import { ChevronDown, GitBranch, RefreshCw, Tag } from 'lucide-svelte';

	interface Props {
		id: string;
		value: string;
		onchange: (ref: string) => void;
	}
	let { id, value, onchange }: Props = $props();

	let open = $state(false);
	let query = $state('');
	let loading = $state(false);
	let error = $state('');
	let branches = $state<string[]>([]);
	let tags = $state<string[]>([]);
	let loaded = $state(false);
	let root = $state<HTMLDivElement>();

	const needle = $derived(query.trim().toLowerCase());
	const shownBranches = $derived(branches.filter((name) => name.toLowerCase().includes(needle)));
	const shownTags = $derived(tags.filter((name) => name.toLowerCase().includes(needle)));
	/** A typed ref that is not in the list, when it is a valid ref name. */
	const typed = $derived.by(() => {
		const name = query.trim();
		if (!name || branches.includes(name) || tags.includes(name)) return '';
		return /^[a-zA-Z0-9_./-]+$/.test(name) && !name.startsWith('-') && !name.includes('..')
			? name
			: '';
	});

	/** Read the refs from the server. `refresh` asks the repository again. */
	async function load(refresh = false) {
		loading = true;
		error = '';
		try {
			const response = await fetch(
				`${resolve('/api/settings/source-refs')}${refresh ? '?refresh=1' : ''}`,
				{ cache: 'no-store' }
			);
			const result = await response.json();
			if (!response.ok) throw new Error(result.message);
			branches = result.branches;
			tags = result.tags;
			loaded = true;
		} catch (cause) {
			error =
				cause instanceof Error && cause.message
					? cause.message
					: 'The branch list could not be read. Type the branch or tag.';
		} finally {
			loading = false;
		}
	}

	function toggle() {
		open = !open;
		if (open && !loaded && !loading) void load();
	}

	function select(ref: string) {
		onchange(ref);
		open = false;
		query = '';
	}

	/** Close the menu on Escape and on a click outside it. */
	function keys(event: KeyboardEvent) {
		if (event.key === 'Escape' && open) {
			event.stopPropagation();
			open = false;
		} else if (event.key === 'Enter' && open && typed) {
			event.preventDefault();
			select(typed);
		}
	}
	function outside(event: MouseEvent) {
		if (open && root && !root.contains(event.target as Node)) open = false;
	}
</script>

<svelte:window onclick={outside} />
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="picker" bind:this={root} onkeydown={keys}>
	<button
		{id}
		type="button"
		class="current"
		aria-haspopup="listbox"
		aria-expanded={open}
		onclick={toggle}
	>
		<GitBranch size={15} /><span>{value}</span><ChevronDown size={15} />
	</button>
	{#if open}
		<div class="menu">
			<div class="search">
				<!-- svelte-ignore a11y_autofocus -->
				<input
					type="text"
					bind:value={query}
					placeholder="Find a branch or tag, or type a commit"
					aria-label="Find a branch or tag"
					autocomplete="off"
					spellcheck="false"
					autofocus
				/>
				<button
					type="button"
					onclick={() => void load(true)}
					disabled={loading}
					title="Read the branches again"
				>
					<span class:spin={loading}><RefreshCw size={14} /></span> Fetch
				</button>
			</div>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<div class="list" role="listbox" aria-label="Branches and tags">
				{#if typed}
					<button type="button" role="option" aria-selected="false" onclick={() => select(typed)}>
						<span class="ref">Use “{typed}”</span>
					</button>
				{/if}
				{#if shownBranches.length}<p class="group">Branches</p>{/if}
				{#each shownBranches as name (name)}
					<button
						type="button"
						role="option"
						aria-selected={name === value}
						class:selected={name === value}
						onclick={() => select(name)}
					>
						<GitBranch size={13} /><span class="ref">{name}</span>
					</button>
				{/each}
				{#if shownTags.length}<p class="group">Tags</p>{/if}
				{#each shownTags as name (name)}
					<button
						type="button"
						role="option"
						aria-selected={name === value}
						class:selected={name === value}
						onclick={() => select(name)}
					>
						<Tag size={13} /><span class="ref">{name}</span>
					</button>
				{/each}
				{#if loading && !loaded}<p class="empty">Reading the branches…</p>
				{:else if loaded && !shownBranches.length && !shownTags.length && !typed}<p class="empty">
						No branch or tag matches.
					</p>{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.picker {
		position: relative;
	}
	.current {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		min-height: 2.75rem;
		padding: 0.5rem 0.65rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.4rem;
		background: var(--settings-bg);
		color: inherit;
		font-family: ui-monospace, monospace;
		font-size: 0.875rem;
		text-align: left;
	}
	.current span {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.menu {
		position: absolute;
		z-index: 20;
		top: calc(100% + 0.25rem);
		left: 0;
		right: 0;
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
		background: var(--settings-surface);
		box-shadow:
			0 1px 0 #2e344033,
			0 1rem 2.5rem #2e344066;
	}
	.search {
		display: flex;
		gap: 0.5rem;
		padding: 0.5rem;
		border-bottom: 1px solid var(--settings-edge);
	}
	.search input {
		flex: 1;
		min-width: 0;
		min-height: 2.25rem;
		padding: 0.3rem 0.55rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.35rem;
		background: var(--settings-bg);
		color: inherit;
		font-size: 0.875rem;
	}
	.search button {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.3rem 0.6rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.35rem;
		font-size: 0.8rem;
		color: inherit;
	}
	.list {
		max-height: 16rem;
		overflow-y: auto;
		padding: 0.25rem;
	}
	.list button {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		padding: 0.4rem 0.55rem;
		border-radius: 0.3rem;
		color: inherit;
		text-align: left;
	}
	.list button:hover,
	.list button:focus-visible {
		background: var(--settings-bg);
		outline: none;
	}
	.list .selected {
		box-shadow: inset 2px 0 var(--settings-accent);
	}
	.ref {
		font-family: ui-monospace, monospace;
		font-size: 0.85rem;
		overflow-wrap: anywhere;
	}
	.group,
	.empty,
	.error {
		margin: 0;
		padding: 0.4rem 0.55rem 0.2rem;
		font-size: 0.75rem;
		color: var(--settings-dim);
	}
	.error {
		color: #bf616a;
		padding-bottom: 0.4rem;
	}
	.spin {
		display: inline-flex;
		animation: spin 1s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>

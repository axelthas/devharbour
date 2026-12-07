<script lang="ts">
	/**
	 * Version menu of the configure step. Sections: the default branch, release branches and
	 * tags (newest first, as `describe` returns them). The search filters every section; a
	 * name that matches nothing can be used as any other branch. Selecting a version makes
	 * the parent call `describe` again. Escape and a press outside close the menu.
	 */
	import { tick } from 'svelte';
	import { Check, ChevronDown, GitBranch, Loader, Search, Tag } from 'lucide-svelte';
	import { validRefName, type DbRefKind, type DbRefs } from '$lib/guidedBootstrap';

	interface Props {
		refs: DbRefs;
		/** The selected ref name. An empty string is the default branch. */
		selected: string;
		selectedKind: DbRefKind | null;
		busy?: boolean;
		disabled?: boolean;
		onSelect: (ref: string) => void;
	}

	let { refs, selected, selectedKind, busy = false, disabled = false, onSelect }: Props = $props();

	const TAG_LIMIT = 60;
	const uid = $props.id();
	let open = $state(false);
	let query = $state('');
	let active = $state(0);
	let root = $state<HTMLDivElement>();
	let list = $state<HTMLDivElement>();

	interface Item {
		/** Value for `describe --ref`. The default branch is the empty string. */
		value: string;
		name: string;
		kind: 'default' | 'branch' | 'tag' | 'custom';
		date?: string | null;
	}

	const words = $derived(query.trim().toLowerCase().split(/\s+/).filter(Boolean));
	const matches = (name: string) => words.every((w) => name.toLowerCase().includes(w));
	const sections = $derived.by(() => {
		const def: Item[] = matches(refs.default_branch)
			? [{ value: '', name: refs.default_branch, kind: 'default' }]
			: [];
		const release: Item[] = refs.release_branches
			.filter(matches)
			.map((name) => ({ value: name, name, kind: 'branch' }));
		const allTags = refs.tags.filter((t) => matches(t.name));
		const tags: Item[] = allTags
			.slice(0, TAG_LIMIT)
			.map((t) => ({ value: t.name, name: t.name, kind: 'tag', date: t.date }));
		const typed = query.trim();
		const known =
			typed === refs.default_branch ||
			refs.release_branches.includes(typed) ||
			refs.tags.some((t) => t.name === typed);
		const custom: Item[] =
			typed && !known && validRefName(typed) ? [{ value: typed, name: typed, kind: 'custom' }] : [];
		return { def, release, tags, hiddenTags: allTags.length - tags.length, custom };
	});
	const items = $derived([
		...sections.def,
		...sections.release,
		...sections.tags,
		...sections.custom
	]);

	const label = $derived(selected || refs.default_branch);
	const kindLabel = $derived(
		selectedKind === 'tag' ? 'tag' : selectedKind === 'default_branch' ? 'default branch' : 'branch'
	);
	const selectedDate = $derived(refs.tags.find((t) => t.name === selected)?.date ?? null);

	function formatDate(date: string | null | undefined): string {
		if (!date) return '';
		return new Date(date).toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		});
	}

	function toggle() {
		if (disabled) return;
		open = !open;
		query = '';
		active = 0;
	}

	function choose(item: Item) {
		open = false;
		if (item.value !== selected) onSelect(item.value);
	}

	async function move(step: number) {
		if (!items.length) return;
		active = Math.min(items.length - 1, Math.max(0, active + step));
		await tick();
		list?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			void move(1);
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			void move(-1);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const item = items[active];
			if (item) choose(item);
		} else if (event.key === 'Escape') {
			// Close only the menu, not the dialog around it.
			event.preventDefault();
			event.stopPropagation();
			open = false;
		}
	}

	function closeOnOutsidePress(event: PointerEvent) {
		if (open && root && !root.contains(event.target as Node)) open = false;
	}

	function focusOnMount(node: HTMLInputElement) {
		node.focus();
	}
</script>

<svelte:window onpointerdown={closeOnOutsidePress} />

{#snippet group(title: string, entries: Item[], offset: number)}
	{#if entries.length}
		<div
			class="sticky top-0 border-y border-[#d8dee9] bg-[#eceff4] px-3 py-1 text-[10px] font-semibold tracking-wide text-[#4c566a] uppercase first:border-t-0 dark:border-[#4c566a] dark:bg-[#2e3440] dark:text-[#d8dee9]/60"
		>
			{title}
		</div>
		{#each entries as item, i (item.kind + item.name)}
			{@const index = offset + i}
			{@const current = item.value === selected}
			<button
				id="{uid}-ref-{index}"
				type="button"
				role="option"
				aria-selected={index === active}
				tabindex="-1"
				data-active={index === active}
				onclick={() => choose(item)}
				onpointermove={() => (active = index)}
				class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs {index === active
					? 'bg-[#e5e9f0] dark:bg-[#434c5e]'
					: ''} {current
					? 'font-semibold text-[#5e81ac] dark:text-[#88c0d0]'
					: 'text-[#2e3440] dark:text-[#d8dee9]'}"
			>
				{#if item.kind === 'tag'}
					<Tag size={12} class="shrink-0 text-[#a3be8c]" />
				{:else}
					<GitBranch size={12} class="shrink-0 text-[#81a1c1]" />
				{/if}
				<span class="min-w-0 flex-1 truncate font-mono">
					{item.kind === 'custom' ? `Use branch "${item.name}"` : item.name}
				</span>
				<span class="shrink-0 text-[10px] text-[#4c566a] dark:text-[#d8dee9]/50">
					{formatDate(item.date)}
				</span>
				{#if current}<Check size={12} class="shrink-0 text-[#a3be8c]" />{:else}<span
						class="w-3 shrink-0"
					></span>{/if}
			</button>
		{/each}
	{/if}
{/snippet}

<div class="relative" bind:this={root}>
	<button
		type="button"
		onclick={toggle}
		{disabled}
		aria-haspopup="listbox"
		aria-expanded={open}
		data-testid="guided-ref"
		class="flex w-full items-center gap-2 rounded-lg border border-[#d8dee9] bg-white px-3 py-2 text-left text-xs text-[#2e3440] transition-colors hover:border-[#88c0d0] disabled:opacity-60 dark:border-[#4c566a] dark:bg-[#2e3440] dark:text-[#eceff4]"
	>
		{#if busy}
			<Loader size={14} class="shrink-0 animate-spin text-[#88c0d0]" />
		{:else if selectedKind === 'tag'}
			<Tag size={14} class="shrink-0 text-[#a3be8c]" />
		{:else}
			<GitBranch size={14} class="shrink-0 text-[#81a1c1]" />
		{/if}
		<span class="min-w-0 truncate font-mono font-semibold">{label}</span>
		<span
			class="shrink-0 rounded px-1.5 text-[10px] font-semibold {selectedKind === 'tag'
				? 'bg-[#a3be8c]/20 text-[#4f7a35] dark:text-[#a3be8c]'
				: 'bg-[#81a1c1]/20 text-[#5e81ac] dark:text-[#88c0d0]'}">{kindLabel}</span
		>
		<span class="ml-auto shrink-0 text-[11px] text-[#4c566a] dark:text-[#d8dee9]/50">
			{formatDate(selectedDate)}
		</span>
		<ChevronDown size={14} class="shrink-0 text-[#4c566a] dark:text-[#d8dee9]/60" />
	</button>

	{#if open}
		<div
			class="absolute top-full left-0 z-30 mt-1 flex w-full min-w-72 flex-col overflow-hidden rounded-lg border border-[#d8dee9] bg-white shadow-lg dark:border-[#4c566a] dark:bg-[#3b4252]"
		>
			<label
				class="flex items-center gap-2 border-b border-[#d8dee9] px-3 py-2 dark:border-[#4c566a]"
			>
				<Search size={12} class="shrink-0 text-[#4c566a] dark:text-[#d8dee9]/60" />
				<input
					{@attach focusOnMount}
					bind:value={query}
					oninput={() => (active = 0)}
					onkeydown={onKeydown}
					type="search"
					role="combobox"
					aria-label="Search branches and tags"
					aria-expanded="true"
					aria-controls="{uid}-refs"
					aria-activedescendant={items[active] ? `${uid}-ref-${active}` : undefined}
					placeholder="Search branches and tags"
					autocomplete="off"
					spellcheck="false"
					class="min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-[#2e3440] outline-none placeholder:text-[#4c566a]/70 focus:ring-0 dark:text-[#eceff4] dark:placeholder:text-[#d8dee9]/40"
				/>
			</label>
			<div
				bind:this={list}
				id="{uid}-refs"
				role="listbox"
				aria-label="Versions"
				class="max-h-72 overflow-y-auto"
			>
				{@render group('Default branch', sections.def, 0)}
				{@render group('Release branches', sections.release, sections.def.length)}
				{@render group(
					'Tags · newest first',
					sections.tags,
					sections.def.length + sections.release.length
				)}
				{#if sections.hiddenTags > 0}
					<p class="px-3 py-1.5 text-[11px] text-[#4c566a] dark:text-[#d8dee9]/50">
						{sections.hiddenTags} more tags · type to search
					</p>
				{/if}
				{@render group(
					'Other branch',
					sections.custom,
					sections.def.length + sections.release.length + sections.tags.length
				)}
				{#if !items.length}
					<p class="px-3 py-2 text-xs text-[#4c566a] italic dark:text-[#d8dee9]/60">
						No branch or tag matches "{query}"
					</p>
				{/if}
			</div>
		</div>
	{/if}
</div>

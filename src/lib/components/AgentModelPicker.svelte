<!--
	Pick a model from the providers connected in OpenCode. The menu opens upward from the composer,
	groups models by provider and filters them as you type. Opening it reloads the list, so models
	that OpenCode loads after start appear without a page reload.
-->
<script lang="ts">
	import { Check, ChevronDown, RefreshCw, Search } from 'lucide-svelte';
	import type { ChatModel, ModelRef } from '$lib/chatTypes';

	interface Props {
		models: ChatModel[];
		value?: ModelRef;
		loading: boolean;
		disabled?: boolean;
		/** openwork: only OpenWork models are offered, by Tern policy. */
		policy?: 'openwork' | 'all';
		/** Show the OpenWork sign-in when OpenWork is available but not signed in. */
		signIn?: () => void;
		onReload: () => void;
		onChange: (model: ModelRef) => void;
	}
	let {
		models,
		value,
		loading,
		disabled = false,
		policy = 'all',
		signIn,
		onReload,
		onChange
	}: Props = $props();
	let open = $state(false);
	let query = $state('');
	let root = $state<HTMLDivElement>();

	const same = (a?: ModelRef, b?: ModelRef) => a?.id === b?.id && a?.providerID === b?.providerID;
	const current = $derived(models.find((m) => same(m, value)));
	const groups = $derived.by(() => {
		const q = query.trim().toLowerCase();
		const found: [string, ChatModel[]][] = [];
		for (const m of models) {
			const provider = m.provider ?? m.providerID;
			if (q && !`${m.name} ${provider} ${m.id}`.toLowerCase().includes(q)) continue;
			const group = found.find(([name]) => name === provider);
			if (group) group[1].push(m);
			else found.push([provider, [m]]);
		}
		return found;
	});

	/** Context window as 200k or 1M. */
	function size(tokens?: number): string {
		if (!tokens) return '';
		return tokens >= 1_000_000
			? `${Math.round(tokens / 100_000) / 10}M`
			: `${Math.round(tokens / 1000)}k`;
	}
	/** Open the menu and refresh the model list. */
	function toggle() {
		open = !open;
		query = '';
		if (open) onReload();
	}
	$effect(() => {
		if (!open) return;
		const close = (event: MouseEvent) => {
			if (root && !root.contains(event.target as Node)) open = false;
		};
		const escape = (event: KeyboardEvent) => {
			if (event.key === 'Escape') open = false;
		};
		document.addEventListener('mousedown', close);
		document.addEventListener('keydown', escape);
		return () => {
			document.removeEventListener('mousedown', close);
			document.removeEventListener('keydown', escape);
		};
	});
</script>

<div class="relative" bind:this={root}>
	<button
		type="button"
		class="flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm hover:bg-[#88c0d0]/15 disabled:opacity-40"
		aria-expanded={open}
		aria-haspopup="listbox"
		{disabled}
		onclick={toggle}
	>
		<span class="max-w-44 truncate font-medium"
			>{current?.name ?? (value ? value.id : 'Default model')}</span
		>
		{#if current?.provider}<span class="hidden opacity-60 sm:inline">{current.provider}</span>{/if}
		<ChevronDown size={14} />
	</button>
	{#if open}
		<div
			class="absolute bottom-full left-0 z-50 mb-2 w-80 rounded-xl border border-[#d8dee9] bg-[#eceff4] p-1 text-sm shadow-[0_1px_2px_#0003,0_16px_40px_#0004] dark:border-[#4c566a] dark:bg-[#3b4252]"
		>
			<label class="flex h-9 items-center gap-2 rounded-lg px-2.5">
				<Search size={15} class="opacity-60" />
				<!-- svelte-ignore a11y_autofocus -->
				<input
					autofocus
					bind:value={query}
					placeholder="Search models"
					aria-label="Search models"
					class="min-w-0 flex-1 bg-transparent outline-none placeholder:opacity-60"
				/>
			</label>
			<div
				class="max-h-72 overflow-y-auto border-t border-[#d8dee9] pt-1 dark:border-[#4c566a]"
				role="listbox"
				aria-label="Models"
			>
				{#each groups as [provider, items] (provider)}
					<div class="px-2.5 pt-2 pb-1 text-xs opacity-60">{provider}</div>
					{#each items as m (`${m.providerID}/${m.id}`)}
						<button
							type="button"
							role="option"
							aria-selected={same(m, value)}
							class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[#88c0d0]/15"
							onclick={() => {
								onChange({ id: m.id, providerID: m.providerID });
								open = false;
							}}
						>
							<span class="grid size-4 place-items-center"
								>{#if same(m, value)}<Check
										size={15}
										class="text-[#5e81ac] dark:text-[#88c0d0]"
									/>{/if}</span
							>
							<span class="min-w-0 flex-1 truncate">{m.name}</span>
							<span class="shrink-0 font-mono text-xs opacity-60">{size(m.context)}</span>
						</button>
					{/each}
				{/each}
				{#if !groups.length}
					<div class="space-y-2 px-2.5 py-3">
						<p class="opacity-70">
							{loading
								? 'Loading models…'
								: query
									? `No model matches “${query}”.`
									: 'OpenCode lists no models yet.'}
						</p>
						{#if !loading && !query}
							<button
								type="button"
								class="flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-[#88c0d0]/15"
								onclick={onReload}><RefreshCw size={14} /> Load again</button
							>
						{/if}
					</div>
				{/if}
			</div>
			<div
				class="flex items-center gap-2 border-t border-[#d8dee9] px-2.5 py-2 text-xs leading-5 dark:border-[#4c566a]"
			>
				{#if policy === 'openwork'}
					<span class="opacity-70">Only OpenWork models are offered, by Tern policy.</span>
				{:else if signIn}
					<span class="flex-1 opacity-70">Your organization's models come from OpenWork.</span>
					<button
						type="button"
						class="rounded-md px-2 py-1 font-medium text-[#5e81ac] hover:bg-[#88c0d0]/15 dark:text-[#88c0d0]"
						onclick={() => {
							open = false;
							signIn?.();
						}}>Sign in to OpenWork</button
					>
				{:else}
					<span class="opacity-70"
						>Models from the providers connected in OpenCode. Connect more with <span
							class="font-mono">/connect</span
						> in the TUI.</span
					>
				{/if}
			</div>
		</div>
	{/if}
</div>

<script lang="ts">
	/**
	 * The Editor app of the desktop shell. It starts the editor of the selected target,
	 * shows the real start steps, and keeps the frames of running editors mounted.
	 */
	import { Check, CircleAlert, LoaderCircle } from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import { editorTargetKey, type EditorStore, type EditorTarget } from '$lib/editor.svelte';

	interface Props {
		store: EditorStore;
		/** The target of the current route, or null on another route. */
		target: EditorTarget | null;
		/** Folder from the route. Undefined: the default folder of the session. */
		folder?: string;
		visible: boolean;
	}
	let { store, target, folder, visible }: Props = $props();

	const session = $derived(store.sessionFor(target));
	const frame = $derived(store.frameOf(session?.id));
	const failure = $derived(target ? store.errors[editorTargetKey(target)] : undefined);

	// Opening the route starts the editor. A failure waits for Retry.
	$effect(() => {
		const wanted = visible ? target : null;
		const current = session;
		const path = folder;
		if (!wanted || !store.status.available) return;
		untrack(() => {
			if (!current) void store.ensure(wanted);
			else if (current.state === 'running')
				void store.open(wanted, current, path ?? current.folder);
		});
	});
</script>

<!-- Keep DOM order stable: moving an iframe node can reload it. -->
{#each store.frames.toSorted((a, b) => a.instance - b.instance) as item (item.instance)}
	{@const shown = visible && frame?.instance === item.instance}
	<iframe
		src={item.target}
		title={shown ? `Editor: ${session?.title ?? ''}` : 'Background editor'}
		allow="fullscreen; clipboard-read; clipboard-write"
		referrerpolicy="no-referrer"
		inert={!shown}
		class="absolute inset-0 size-full border-0 {shown ? 'pointer-events-auto' : 'invisible'}"
	></iframe>
{/each}

{#if visible && target && !frame}
	<div class="pointer-events-auto grid h-full place-items-center overflow-auto p-6">
		<div class="w-full max-w-lg space-y-4" role="status">
			{#if store.expired}
				<p>Your dashboard session expired.</p>
				<a class="underline" href={resolve('/login')}>Sign in</a>
			{:else if !store.status.available}
				<p class="font-semibold">The editor is not available in this deployment.</p>
				<p class="text-sm opacity-80">{store.status.reason}</p>
			{:else if failure || session?.state === 'failed'}
				<p class="flex items-center gap-2 font-semibold text-[#bf616a]">
					<CircleAlert size={18} /> The editor did not start
				</p>
				<p class="text-sm">{failure ?? session?.message}</p>
				<button
					type="button"
					class="rounded-lg border border-[#4c566a]/40 px-3 py-1.5 text-sm font-semibold hover:bg-[#81a1c1]/20"
					onclick={() => void store.retry(target)}>Try again</button
				>
			{:else}
				<p class="font-semibold">
					Starting the editor{session ? ` in ${session.containerName}` : ''}
				</p>
				<ol class="space-y-2 text-sm">
					{#each session?.steps ?? [] as item (item.text)}
						<li class="flex items-center gap-2 {item.state === 'pending' ? 'opacity-60' : ''}">
							{#if item.state === 'done'}<Check size={16} class="shrink-0 text-[#a3be8c]" />
							{:else if item.state === 'active'}<LoaderCircle
									size={16}
									class="shrink-0 text-[#88c0d0] motion-safe:animate-spin"
								/>
							{:else}<span class="grid size-4 shrink-0 place-items-center" aria-hidden="true"
									><span class="size-1.5 rounded-full bg-current opacity-60"></span></span
								>{/if}
							<span>{item.text}</span>
						</li>
					{/each}
				</ol>
			{/if}
		</div>
	</div>
{/if}

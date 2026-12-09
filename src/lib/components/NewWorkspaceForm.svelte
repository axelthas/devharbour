<script lang="ts">
	/** Create an empty workspace folder below the workspace root. */
	import { FolderPlus, Loader } from 'lucide-svelte';
	import { errorMessage, requestJson } from '$lib/requests';
	import { ui } from './guided/styles';

	interface Props {
		workspaceRoot: string;
		/** Called with the path of the new folder. */
		onCreated: (path: string) => Promise<void> | void;
		onCancel?: () => void;
		/** For a narrow place: show the workspace root below the field, and focus the field. */
		compact?: boolean;
	}
	let { workspaceRoot, onCreated, onCancel, compact = false }: Props = $props();
	let name = $state('');
	let busy = $state(false);
	let error = $state('');
	const valid = $derived(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.endsWith('.'));

	async function create(event: SubmitEvent) {
		event.preventDefault();
		if (!valid || busy) return;
		busy = true;
		error = '';
		try {
			const result = await requestJson<{ path: string }>('/api/workspaces', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name })
			});
			name = '';
			await onCreated(result.path);
		} catch (cause) {
			error = errorMessage(cause);
		} finally {
			busy = false;
		}
	}
</script>

<form onsubmit={create} class="space-y-2" data-testid="new-workspace-form">
	<label class={ui.label} for="new-workspace-name">Folder name</label>
	<div class="flex flex-wrap items-center gap-2">
		<div class="{ui.control} min-w-0 flex-1">
			{#if !compact}<span class="shrink-0 font-mono {ui.dim}">{workspaceRoot}/</span>{/if}
			<!-- svelte-ignore a11y_autofocus -->
			<input
				id="new-workspace-name"
				autofocus={compact}
				bind:value={name}
				placeholder="my-project"
				autocomplete="off"
				spellcheck="false"
				class="min-w-0 flex-1 bg-transparent font-mono outline-none"
				aria-invalid={name && !valid ? 'true' : undefined}
			/>
		</div>
		<button type="submit" class={ui.primary} disabled={!valid || busy}>
			{#if busy}<Loader size={12} class="animate-spin" />{:else}<FolderPlus size={12} />{/if}
			{compact ? 'Create' : 'Create workspace'}
		</button>
		{#if onCancel}<button type="button" class={ui.ghost} onclick={onCancel}>Cancel</button>{/if}
	</div>
	{#if compact}<p class="truncate font-mono text-[11px] {ui.dim}">{workspaceRoot}/{name}</p>{/if}
	{#if name && !valid}
		<p class="text-xs text-[#bf616a]">
			Use letters, digits, dots, hyphens or underscores. Start with a letter or digit.
		</p>
	{/if}
	{#if error}<p class="text-xs text-[#bf616a]" role="alert">{error}</p>{/if}
</form>

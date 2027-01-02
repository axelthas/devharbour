<script lang="ts">
	/** Clone a repository into one workspace with its Git URL. */
	import { resolve } from '$app/paths';
	import { GitBranch, Loader } from 'lucide-svelte';
	import { errorMessage, requestJson } from '$lib/requests';
	import { ui } from './guided/styles';

	interface Props {
		workspacePath: string;
		onCloned: () => Promise<void> | void;
	}
	let { workspacePath, onCloned }: Props = $props();
	let url = $state('');
	let busy = $state(false);
	let error = $state('');
	const id = $derived(`clone-url-${workspacePath.split('/').pop()}`);
	/** True for git@host:path and ssh:// URLs, which need the SSH agent. */
	const ssh = $derived(/^(ssh:\/\/|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:)/.test(url.trim()));

	async function clone(event: SubmitEvent) {
		event.preventDefault();
		if (!url.trim() || busy) return;
		busy = true;
		error = '';
		try {
			await requestJson('/api/workspaces/clone', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ workspace: workspacePath, url: url.trim() })
			});
			url = '';
			await onCloned();
		} catch (cause) {
			error = errorMessage(cause);
		} finally {
			busy = false;
		}
	}
</script>

<form onsubmit={clone} class="space-y-2 px-8 py-3" data-testid="clone-repository-form">
	<label class={ui.label} for={id}>Clone a repository into this workspace</label>
	<div class="flex flex-wrap items-center gap-2">
		<div class="{ui.control} min-w-0 flex-1">
			<input
				{id}
				bind:value={url}
				placeholder="https://github.com/owner/repository.git"
				autocomplete="off"
				spellcheck="false"
				disabled={busy}
				class="min-w-0 flex-1 bg-transparent font-mono outline-none"
			/>
		</div>
		<button type="submit" class={ui.primary} disabled={!url.trim() || busy}>
			{#if busy}<Loader size={12} class="animate-spin" />Cloning…{:else}<GitBranch
					size={12}
				/>Clone{/if}
		</button>
	</div>
	<p class="text-xs {ui.dim}">
		{#if ssh}
			An SSH URL uses the SSH agent of the host. Without an agent, select one in
			<!-- eslint-disable svelte/no-navigation-without-resolve -- the href is already resolved --><a
				class="underline"
				href={`${resolve('/(desktop)/apps/devharbour/settings')}?section=host`}
				>Settings, Workspace and SSH</a
			><!-- eslint-enable svelte/no-navigation-without-resolve -->.
		{:else}
			An HTTPS URL of a public repository works at once. A private repository needs an SSH URL, for
			example git@host:group/repository.git.
		{/if}
		After the clone, a repository with a devcontainer shows Build &amp; Start.
	</p>
	{#if error}<p class="text-xs text-[#bf616a]" role="alert">{error}</p>{/if}
</form>

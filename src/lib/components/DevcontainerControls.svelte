<script lang="ts">
	import { Code, Hammer, Network, Play, RotateCw, Square, Trash2 } from 'lucide-svelte';
	import { buildAttachedContainerUri } from '$lib/vscode';
	import type { ContainerData } from '$lib/types';
	import type { ContainerActions } from '$lib/containerActions.svelte';

	interface Props {
		container: ContainerData;
		actions: ContainerActions;
		vscodeSshHost?: string;
		onConnectNetwork?: () => void;
	}
	let { container, actions, vscodeSshHost = '', onConnectNetwork }: Props = $props();
	const running = $derived(container.state === 'running');
	const attach = $derived(buildAttachedContainerUri(container.name, vscodeSshHost));
</script>

<div
	class="flex flex-wrap items-center gap-1 text-xs"
	aria-label={`Controls for ${container.projectName}`}
>
	{#if running}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- vscode is an external application protocol -->
		<a
			href={attach}
			aria-label={`Attach VS Code to ${container.projectName}`}
			title="Attach VS Code to this running container"
			class="control"><Code size={14} /><span>Attach VS Code</span></a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		<button
			type="button"
			disabled={actions.busy}
			onclick={() => void actions.run('restart')}
			title="Restart"
			class="control"><RotateCw size={14} /><span>Restart</span></button
		>
		<button
			type="button"
			disabled={actions.busy}
			onclick={() => void actions.run('stop')}
			title="Stop"
			class="control"><Square size={14} /><span>Stop</span></button
		>
	{:else}
		<button
			type="button"
			disabled
			title="Start this container before attaching VS Code"
			aria-label={`Attach VS Code to ${container.projectName}`}
			class="control"><Code size={14} /><span>Attach VS Code</span></button
		>
		<button
			type="button"
			disabled={actions.busy}
			onclick={() => void actions.run('start')}
			title="Start"
			class="control"><Play size={14} /><span>Start</span></button
		>
	{/if}
	<button
		type="button"
		disabled={actions.busy || !actions.canRebuild}
		onclick={() => void actions.rebuild()}
		title={actions.canRebuild
			? 'Rebuild and restart'
			: 'Rebuild unavailable: workspace or exact configuration is missing'}
		aria-label={`Rebuild and restart ${container.projectName}`}
		class="control"><Hammer size={14} /><span>Rebuild</span></button
	>
	{#if onConnectNetwork}<button
			type="button"
			disabled={actions.busy || !running}
			onclick={onConnectNetwork}
			title="Connect to network"
			aria-label={`Connect ${container.projectName} to network`}
			class="control"><Network size={14} /><span class="sr-only">Network</span></button
		>{/if}
	<button
		type="button"
		disabled={actions.busy}
		onclick={() => void actions.run('delete')}
		title="Delete container"
		aria-label={`Delete ${container.projectName}`}
		class="control danger"><Trash2 size={14} /><span class="sr-only">Delete</span></button
	>
</div>

<style>
	.control {
		display: inline-flex;
		min-height: 2rem;
		align-items: center;
		gap: 0.3rem;
		border: 1px solid #4c566a55;
		border-radius: 0.5rem;
		padding: 0.25rem 0.45rem;
		white-space: nowrap;
	}
	.control:hover {
		background: #81a1c133;
	}
	.control:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.danger {
		color: #bf616a;
	}
</style>

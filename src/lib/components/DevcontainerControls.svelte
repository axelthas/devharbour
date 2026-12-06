<script lang="ts">
	import {
		Code,
		Globe,
		Hammer,
		Network,
		Play,
		RotateCw,
		SquareCode,
		Square,
		Trash2
	} from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import { buildOpenWithVscodeUri } from '$lib/vscode';
	import type { ContainerData } from '$lib/types';
	import type { ContainerActions } from '$lib/containerActions.svelte';
	import { useVscodeDev } from '$lib/vscodeDev.svelte';

	interface Props {
		container: ContainerData;
		actions: ContainerActions;
		vscodeSshHost?: string;
		onConnectNetwork?: () => void;
		/** Plain Docker containers have no rebuild. */
		rebuild?: boolean;
	}
	let {
		container,
		actions,
		vscodeSshHost = '',
		onConnectNetwork,
		rebuild = true
	}: Props = $props();
	const running = $derived(container.state === 'running');
	// The same link as Open with > VS Code: the project inside the running devcontainer,
	// or the host folder while the container is stopped.
	const hostPath = $derived(container.localWorkspacePath ?? '');
	const vscodeHref = $derived(buildOpenWithVscodeUri(hostPath, container, vscodeSshHost));
	const vscodeAvailable = $derived(running || Boolean(hostPath));
	// The vscode.dev control exists only when the deployment enables VS Code tunnels.
	const vscodeDev = useVscodeDev();
</script>

<div
	class="flex flex-wrap items-center gap-1 text-xs"
	aria-label={`Controls for ${container.projectName}`}
>
	{#if running}
		<a
			href={resolve('/(desktop)/containers/[id]/[app]', { id: container.id, app: 'editor' })}
			data-sveltekit-noscroll
			aria-label={`Open the editor of ${container.projectName} in DevHarbour`}
			title="Editor in DevHarbour: code-server in this container"
			class="control"><SquareCode size={14} /><span>Editor</span></a
		>
	{:else}
		<button
			type="button"
			disabled
			title="Start the container first"
			aria-label={`Open the editor of ${container.projectName} in DevHarbour`}
			class="control"><SquareCode size={14} /><span>Editor</span></button
		>
	{/if}
	{#if vscodeAvailable}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- vscode is an external application protocol -->
		<a
			href={vscodeHref}
			rel="external"
			aria-label={`Open ${container.projectName} in VS Code`}
			title={!running
				? 'Container stopped: open the host folder'
				: container.isDevcontainer
					? 'Open the project inside this devcontainer'
					: 'Attach VS Code to this container'}
			class="control"><Code size={14} /><span>VS Code</span></a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{:else}
		<button
			type="button"
			disabled
			title="No host folder is known for this stopped container"
			aria-label={`Open ${container.projectName} in VS Code`}
			class="control"><Code size={14} /><span>VS Code</span></button
		>
	{/if}
	{#if vscodeDev?.status.enabled && running}
		<a
			href={resolve('/(desktop)/containers/[id]/[app]', { id: container.id, app: 'vscode-dev' })}
			data-sveltekit-noscroll
			aria-label={`Open ${container.projectName} in vscode.dev`}
			title="vscode.dev: VS Code Server in this container, through a VS Code tunnel"
			class="control"><Globe size={14} /><span>vscode.dev</span></a
		>
	{/if}
	{#if running}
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
			disabled={actions.busy}
			onclick={() => void actions.run('start')}
			title="Start"
			class="control"><Play size={14} /><span>Start</span></button
		>
	{/if}
	{#if rebuild}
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
	{/if}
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

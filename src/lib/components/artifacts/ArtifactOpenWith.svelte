<script lang="ts">
	/** Open the verified working tree of a running web app branch. */
	import { onMount } from 'svelte';
	import { ChevronDown, Code, SquareCode } from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import { btn } from '$lib/artifactUi';
	import {
		ARTIFACT_SSH_HOST_KEY,
		artifactHostVscodeUri,
		artifactVscodeUri
	} from '$lib/artifactVscode';
	import RowMenu from '$lib/components/RowMenu.svelte';

	interface Props {
		/** Twelve-character Docker ID of the running draft runner. */
		runner: string;
		/** Docker name of the draft runner, for the VS Code attach link. */
		runnerName: string;
		branch?: string;
		checkout?: string;
		vscodeSshHost?: string;
		disabled?: boolean;
	}
	let {
		runner,
		runnerName,
		branch,
		checkout,
		vscodeSshHost = '',
		disabled = false
	}: Props = $props();

	const editorHref = $derived(
		resolve('/(desktop)/containers/[id]/[app]', { id: runner, app: 'editor' })
	);
	let ssh = $state<{ saved: string | null; hostname: string }>({ saved: null, hostname: '' });
	const vscodeHref = $derived(
		artifactVscodeUri(runnerName, vscodeSshHost, ssh.saved, ssh.hostname)
	);

	const checkoutHref = $derived(
		checkout ? artifactHostVscodeUri(checkout, vscodeSshHost, ssh.saved, ssh.hostname) : ''
	);

	/** Read the browser preference at startup and immediately before desktop launch. */
	function readSshHost() {
		const saved = localStorage.getItem(ARTIFACT_SSH_HOST_KEY);
		const hostname = location.hostname;
		ssh = { saved, hostname };
		return artifactVscodeUri(runnerName, vscodeSshHost, saved, hostname);
	}

	onMount(() => {
		readSshHost();
	});
</script>

<RowMenu
	label={`Open branch ${branch ?? ''} with`}
	menuLabel="Open the branch with"
	title="Open the files of this branch in an editor"
	width={264}
	height={checkout ? 198 : 160}
	align="end"
	{disabled}
	triggerClass={btn}
>
	{#snippet trigger()}
		Open with <ChevronDown size={13} />
	{/snippet}
	{#snippet children(close: () => void)}
		<span class="menu-caption">{branch ? `Branch ${branch} · ` : ''}files in /app</span>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- a vscode: link -->
		<a role="menuitem" tabindex="-1" href={editorHref} data-sveltekit-noscroll onclick={close}>
			<SquareCode size={15} class="text-[#88c0d0]" /><span class="menu-text">Editor</span>
			<span class="menu-hint" aria-hidden="true">code-server here</span>
		</a>
		<a
			role="menuitem"
			tabindex="-1"
			href={vscodeHref}
			rel="external"
			onclick={(event) => {
				event.currentTarget.href = readSshHost();
				close();
			}}
		>
			<Code size={15} /><span class="menu-text">VS Code</span>
			<span class="menu-hint" aria-hidden="true">attach · /app</span>
		</a>

		{#if checkoutHref}
			<a role="menuitem" tabindex="-1" href={checkoutHref} rel="external" onclick={close}>
				<Code size={15} /><span class="menu-text">VS Code on host</span>
				<span class="menu-hint" aria-hidden="true">Git checkout</span>
			</a>
		{/if}

		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		<span class="menu-caption">Commit changes here when you are done.</span>
	{/snippet}
</RowMenu>

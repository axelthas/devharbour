<script lang="ts">
	/**
	 * Open with menu of a running web app branch. Every choice opens the branch working tree
	 * (`/app`) in its draft runner. The server verifies the runner before an editor starts.
	 */
	import { ChevronDown, Code, SquareCode } from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import { btn } from '$lib/artifactUi';
	import RowMenu from '$lib/components/RowMenu.svelte';
	import { buildAttachedContainerUri } from '$lib/vscode';

	interface Props {
		/** Twelve-character Docker ID of the running draft runner. */
		runner: string;
		/** Docker name of the draft runner, for the VS Code attach link. */
		runnerName: string;
		branch?: string;
		vscodeSshHost?: string;
		disabled?: boolean;
	}
	let { runner, runnerName, branch, vscodeSshHost = '', disabled = false }: Props = $props();

	/** The branch working tree in the draft runner. */
	const FOLDER = '/app';
	const editorHref = $derived(
		resolve('/(desktop)/containers/[id]/[app]', { id: runner, app: 'editor' })
	);
	const vscodeHref = $derived(buildAttachedContainerUri(runnerName, vscodeSshHost, FOLDER));
</script>

<RowMenu
	label={`Open branch ${branch ?? ''} with`}
	menuLabel="Open the branch with"
	title="Open the files of this branch in an editor"
	width={264}
	height={160}
	align="end"
	{disabled}
	triggerClass={btn}
>
	{#snippet trigger()}
		Open with <ChevronDown size={13} />
	{/snippet}
	{#snippet children(close: () => void)}
		<span class="menu-caption">{branch ? `Branch ${branch} · ` : ''}files in {FOLDER}</span>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- a vscode: link -->
		<a role="menuitem" tabindex="-1" href={editorHref} data-sveltekit-noscroll onclick={close}>
			<SquareCode size={15} class="text-[#88c0d0]" /><span class="menu-text">Editor</span>
			<span class="menu-hint" aria-hidden="true">code-server here</span>
		</a>
		<a role="menuitem" tabindex="-1" href={vscodeHref} rel="external" onclick={close}>
			<Code size={15} /><span class="menu-text">VS Code</span>
			<span class="menu-hint" aria-hidden="true">attach · {FOLDER}</span>
		</a>

		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		<span class="menu-caption">Commit changes here when you are done.</span>
	{/snippet}
</RowMenu>

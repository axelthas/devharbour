<script lang="ts">
	/**
	 * The empty state of Local Workspaces: two ways to get the first workspace.
	 * An empty workspace needs nothing. Dev Bootstrap creates a complete solution.
	 */
	import { resolve } from '$app/paths';
	import { Download, FolderPlus, Layers } from 'lucide-svelte';
	import NewWorkspaceForm from './NewWorkspaceForm.svelte';
	import { ui } from './guided/styles';

	interface Props {
		workspaceRoot: string;
		/** False when Dev Bootstrap is not installed; undefined while its status loads. */
		bootstrapInstalled?: boolean;
		onCreated: (path: string) => Promise<void> | void;
		onInstallBootstrap: () => void;
	}
	let { workspaceRoot, bootstrapInstalled, onCreated, onInstallBootstrap }: Props = $props();
</script>

<div class="{ui.box} overflow-hidden" data-testid="first-workspace">
	<div class="border-b border-[#d8dee9] px-5 py-3 dark:border-[#4c566a]">
		<h3 class="text-sm font-bold {ui.text}">Start your first workspace</h3>
		<p class="mt-0.5 text-xs {ui.dim}">
			A workspace is a folder in {workspaceRoot} that holds one or more repositories. DevHarbour builds
			and starts the devcontainer of each repository.
		</p>
	</div>
	<div class="grid gap-px bg-[#d8dee9] md:grid-cols-2 dark:bg-[#4c566a]">
		<div class="space-y-3 bg-white p-5 dark:bg-[#3b4252]">
			<div class="flex items-center gap-2">
				<FolderPlus size={16} class="text-[#5e81ac] dark:text-[#88c0d0]" />
				<h4 class="text-sm font-semibold {ui.text}">Empty workspace</h4>
			</div>
			<p class="text-xs {ui.dim}">
				Create a folder, then clone your repositories into it with their Git URL. Use this for your
				own projects.
			</p>
			<NewWorkspaceForm {workspaceRoot} {onCreated} />
		</div>
		<div class="space-y-3 bg-white p-5 dark:bg-[#3b4252]">
			<div class="flex items-center gap-2">
				<Layers size={16} class="text-[#5e81ac] dark:text-[#88c0d0]" />
				<h4 class="text-sm font-semibold {ui.text}">Complete solution with Dev Bootstrap</h4>
			</div>
			<p class="text-xs {ui.dim}">
				Dev Bootstrap is a setup tool. It creates a workspace for a solution, clones every
				repository of the solution at the correct version, and prepares the devcontainers.
			</p>
			{#if bootstrapInstalled}
				<p class="text-xs {ui.dim}">
					Dev Bootstrap is installed. Select <strong>New workspace</strong> in the Dev Bootstrap strip
					above.
				</p>
			{:else}
				<p class="text-xs {ui.dim}">
					The install takes about 1 minute. It checks the host first and shows the fix for each
					failed check. It needs an SSH key in the agent: without an agent, select one in
					<!-- eslint-disable svelte/no-navigation-without-resolve -- the href is already resolved --><a
						class="underline"
						href={`${resolve('/apps/devharbour/settings')}?section=host`}
						>Settings, Workspace and SSH</a
					><!-- eslint-enable svelte/no-navigation-without-resolve -->.
				</p>
				<button
					type="button"
					class={ui.secondary}
					onclick={onInstallBootstrap}
					disabled={bootstrapInstalled === undefined}
					data-testid="first-workspace-install"
				>
					<Download size={12} />Install Dev Bootstrap
				</button>
			{/if}
		</div>
	</div>
</div>

<script lang="ts">
	import { gitLabProjectName, publishProjectPath } from '$lib/artifactMarketplace';
	import { input, label } from '$lib/artifactUi';

	interface Props {
		title: string;
		namespace: string;
	}

	let { title, namespace }: Props = $props();
	let requested = $state('');
	const path = $derived(publishProjectPath(title, requested));
	const name = $derived(gitLabProjectName(title, path));
</script>

<label class={label}>
	Project path
	<input
		name="slug"
		class="{input} font-mono"
		placeholder={publishProjectPath(title)}
		bind:value={requested}
		maxlength="255"
	/>
</label>
<p class="text-xs break-all opacity-75">GitLab path: <code>{namespace}/{path}</code></p>
{#if name !== title}
	<p class="text-xs opacity-75">GitLab project name: {name}. The library name stays the same.</p>
{/if}

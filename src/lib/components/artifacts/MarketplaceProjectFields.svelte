<script lang="ts">
	import { gitLabProjectName, publishProjectPath } from '$lib/artifactMarketplace';
	import { input, label } from '$lib/artifactUi';

	interface Props {
		title: string;
		namespace: string;
	}

	let { title, namespace }: Props = $props();
	let requested = $state('');
	let requestedName = $state('');
	const path = $derived(publishProjectPath(title, requested));
	const defaultName = $derived(gitLabProjectName(title, path));
	const name = $derived(gitLabProjectName(requestedName.trim() || title, path));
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
<label class={label}>
	GitLab project name
	<input
		name="projectName"
		class={input}
		placeholder={defaultName}
		bind:value={requestedName}
		maxlength="255"
	/>
</label>
<p class="text-xs break-words opacity-75">
	GitLab name: {name}. Changing it does not rename the artifact or change the project path.
</p>

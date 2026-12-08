<script lang="ts">
	/** Settings in the main area of the desktop layout. The layout keeps its sidebar. */
	import SettingsApp from '$lib/settings/SettingsApp.svelte';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>Settings | DevHarbour</title></svelte:head>
<SettingsApp settings={data.settings} embedded />

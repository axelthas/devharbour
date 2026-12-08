<script lang="ts">
	/** Settings as a page of its own, for the phone layout. */
	import SettingsApp from '$lib/settings/SettingsApp.svelte';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>Settings | DevHarbour</title></svelte:head>
<SettingsApp settings={data.settings} />

<script lang="ts">
	import './layout.css';
	import { page } from '$app/state';
	import favicon from '$lib/assets/favicon.svg';

	let { children } = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	{#if page.route.id !== '/artifact-app/[id]'}
		<!-- iOS ignores SVG icons on the home screen; scripts/generate-app-icons.mjs renders this PNG. -->
		<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
		<meta name="apple-mobile-web-app-title" content="DevHarbour" />
		<!-- Use one installation contract on sign-in, desktop and every mobile route. -->
		<link rel="manifest" href="/manifest.webmanifest" />
		<meta name="apple-mobile-web-app-capable" content="yes" />
		<!-- Set this at dashboard launch: iOS may keep this style during client navigation. -->
		<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
		<title>DevHarbour</title>
		<meta
			name="description"
			content="A self-hosted control center for development environments, containers, terminals, and coding tools."
		/>
		{#if !page.url.pathname.startsWith('/mobile')}
			<meta name="theme-color" content="#2e3440" />
		{/if}
	{/if}
</svelte:head>

{@render children()}

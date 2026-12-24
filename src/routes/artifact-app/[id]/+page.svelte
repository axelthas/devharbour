<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { artifactLaunchIconPath } from '$lib/artifactLaunch';
	import { trackVisualViewport } from '$lib/visualViewport.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let starting = $state(false);
	const title = $derived(data.app?.name ?? 'Sign in to DevHarbour');
	const frame = $derived(
		data.app?.runKey &&
			`${resolve('/api/artifacts/[id]/frame', { id: data.app.id })}?commit=${data.app.commit}`
	);
	onMount(() => {
		const installed =
			window.matchMedia('(display-mode: standalone)').matches ||
			(navigator as Navigator & { standalone?: boolean }).standalone;
		if (installed && data.install) void goto(resolve(data.path), { replaceState: true });
		return trackVisualViewport();
	});

	/** Recheck the selected runner on resume without reloading an unchanged frame. */
	function refreshOnResume() {
		if (document.visibilityState === 'visible' && !data.install && !starting) void invalidateAll();
	}
</script>

<svelte:document onvisibilitychange={refreshOnResume} />

<svelte:head>
	<title>{title}</title>
	{#if data.app}
		<link rel="apple-touch-icon" sizes="180x180" href={artifactLaunchIconPath(data.app.id)} />
	{/if}
	<meta name="apple-mobile-web-app-title" content={title} />
	<meta name="apple-mobile-web-app-capable" content="yes" />
	<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
	<meta name="theme-color" content={data.app?.themeColor ?? '#2e3440'} />
	<meta name="robots" content="noindex" />
	{#if data.app}
		<link rel="manifest" href={`${data.path}manifest.webmanifest`} crossorigin="use-credentials" />
	{/if}
</svelte:head>

{#if frame && !data.install}
	<div
		class="fixed inset-x-0 bg-[#2e3440]"
		style:background-color={data.app?.themeColor}
		style:top="var(--visual-viewport-top, 0px)"
		style:height="var(--visual-viewport-height, 100dvh)"
	>
		<div class="artifact-frame-area artifact-frame-area-full-top">
			{#key `${frame}:${data.app?.runKey}`}<iframe
					src={frame}
					{title}
					class="block size-full border-0 bg-white"
				></iframe>{/key}
		</div>
	</div>
{:else}
	<main
		class="grid min-h-dvh place-items-center bg-[#2e3440] px-6 pt-[max(2.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))] text-[#eceff4]"
	>
		<section class="w-full max-w-sm space-y-5" aria-labelledby="launch-title">
			<h1 id="launch-title" class="text-2xl font-semibold">{title}</h1>
			{#if form?.message}<p role="alert" class="text-[#ffc1bd]">{form.message}</p>{/if}
			{#if !data.app}
				<form
					action={data.install ? '?/signIn&install=1' : '?/signIn'}
					method="POST"
					class="space-y-4"
				>
					<input type="hidden" name="install" value={data.install ? '1' : '0'} />
					<label class="block space-y-2">
						<span>DevHarbour password</span>
						<input
							class="block min-h-11 w-full rounded-lg bg-[#3b4252] px-3"
							name="password"
							type="password"
							autocomplete="current-password"
							required
						/>
					</label>
					<button class="min-h-11 w-full rounded-lg bg-[#88c0d0] font-semibold text-[#2e3440]"
						>Sign in</button
					>
				</form>
			{:else if data.install}
				<h2 class="text-lg font-semibold">Add to Home Screen</h2>
				{#if data.https}
					<p>
						Open this page in Safari on your iPhone or iPad. Tap Share, then Add to Home Screen.
						Turn on Open as Web App and tap Add.
					</p>
					<p>
						The icon opens the selected installed version on this host. Stay connected to the
						network that can reach DevHarbour.
					</p>
				{:else}
					<p>
						Open DevHarbour over HTTPS from your iPhone or iPad to set up the Home Screen app. A
						local-only address on this computer will not work from another device.
					</p>
				{/if}
				<a class="flex min-h-11 items-center font-semibold text-[#88c0d0]" href={resolve(data.path)}
					>Open app</a
				>
			{:else}
				<p>The selected installed version is stopped.</p>
				<form
					action="?/start"
					method="POST"
					use:enhance={() => {
						starting = true;
						return async ({ update }) => {
							try {
								await update();
							} finally {
								starting = false;
							}
						};
					}}
				>
					<input type="hidden" name="commit" value={data.app.commit} />
					<button
						disabled={starting}
						class="min-h-11 w-full rounded-lg bg-[#88c0d0] font-semibold text-[#2e3440] disabled:opacity-60"
						>{starting ? 'Starting…' : 'Start app'}</button
					>
				</form>
			{/if}
		</section>
	</main>
{/if}

<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
	const title = $derived(data.app?.name ?? 'Sign in to DevHarbour');
	const query = $derived(data.query ? `&${data.query}` : '');
	const retryHref = $derived(
		`${resolve('/artifact-app/[id]', { id: data.id })}/${data.query ? `?${data.query}` : ''}`
	);
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main class="grid min-h-dvh place-items-center bg-[#2e3440] px-6 py-10 text-[#eceff4]">
	<section class="w-full max-w-sm space-y-5" aria-labelledby="launch-title">
		<h1 id="launch-title" class="text-2xl font-semibold">{title}</h1>
		{#if data.app}<p class="font-semibold">{data.app.label}</p>{/if}
		{#if form?.message}<p role="alert" class="text-[#ffc1bd]">{form.message}</p>{/if}
		{#if data.missingNetworks?.length}
			<p role="status" class="rounded-lg bg-[#ebcb8b]/15 p-3">
				Previously connected Docker {data.missingNetworks.length === 1
					? 'network is'
					: 'networks are'}
				no longer available: {data.missingNetworks.map(({ name }) => name).join(', ')}. You can
				still open the app. To restore access to its services, connect another network in desktop
				Artifacts.
			</p>
		{/if}
		{#if !data.app}
			<form action={`?/signIn${query}`} method="POST" class="space-y-4">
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
		{:else if !data.target}
			<p>
				Stable private app HTTPS is unavailable on this host. Check Tailscale Serve, its reserved
				app ports, and your tailnet access. Local app viewing does not provide private HTTPS to a
				phone.
			</p>
			<a class="block py-2 font-semibold text-[#88c0d0]" href={retryHref} data-sveltekit-reload
				>Retry</a
			>
		{:else if data.running}
			<p>The requested runner is running. Retry the private app link.</p>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- The server returns a verified private external origin. -->
			<a class="block py-2 font-semibold text-[#88c0d0]" href={data.target}
				>{data.missingNetworks?.length ? 'Open app' : 'Retry app'}</a
			>
		{:else}
			<p>This runner is stopped or unavailable. No other runner was opened.</p>
			<form action={`?/start&retry=1${query}`} method="POST">
				<input type="hidden" name="commit" value={data.app.commit} />
				<button class="min-h-11 w-full rounded-lg bg-[#88c0d0] font-semibold text-[#2e3440]"
					>Start runner</button
				>
			</form>
			<a class="block py-2 font-semibold text-[#88c0d0]" href={retryHref} data-sveltekit-reload
				>Retry</a
			>
		{/if}
	</section>
</main>

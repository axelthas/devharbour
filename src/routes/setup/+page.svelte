<script lang="ts">
	/**
	 * First-run setup. The one-time code arrives in the URL fragment, which the browser
	 * does not send to the server in the page request. The form sends it with the password.
	 */
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import brandIcon from '$lib/assets/favicon.svg';
	import type { ActionData, PageData } from './$types';

	interface Props {
		data: PageData;
		form: ActionData;
	}

	let { data, form }: Props = $props();
	let code = $state('');
	let password = $state('');
	let repeat = $state('');

	const tooShort = $derived(password.length > 0 && password.length < 12);
	const differs = $derived(repeat.length > 0 && repeat !== password);
	const ready = $derived(code.length > 0 && password.length >= 12 && repeat === password);

	onMount(() => {
		code = window.location.hash.slice(1);
	});

	const field =
		'w-full rounded-md border border-[#d8dee9] bg-white px-3 py-2.5 text-[#2e3440] shadow-sm outline-none focus:border-[#5e81ac] focus:ring-2 focus:ring-[#81a1c1]/40 dark:border-[#4c566a] dark:bg-[#3b4252] dark:text-[#eceff4]';
</script>

<svelte:head>
	<title>Set up | DevHarbour</title>
	<meta name="robots" content="noindex" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>

<main
	class="flex min-h-screen items-center justify-center bg-[#eceff4] px-6 py-12 text-[#2e3440] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	<section class="w-full max-w-sm" aria-labelledby="setup-title">
		<div class="mb-8 flex items-center gap-3">
			<img src={brandIcon} alt="" aria-hidden="true" width="56" height="56" class="shrink-0" />
			<div>
				<h1 id="setup-title" class="text-xl font-bold text-[#2e3440] dark:text-[#eceff4]">
					Welcome to <span>Dev</span><span class="text-[#5e81ac] dark:text-[#88c0d0]">Harbour</span>
				</h1>
				<p class="text-sm text-[#4c566a] dark:text-[#d8dee9]/70">
					DevHarbour is running. Set a login password to finish.
				</p>
			</div>
		</div>

		{#if !data.pending}
			<p class="text-sm" role="status">
				This setup link is used or expired. To get a new link, run
				<code class="rounded bg-[#d8dee9] px-1.5 py-0.5 dark:bg-[#3b4252]"
					>devharbour reset-password</code
				>
				on the host.
			</p>
			<a
				href={resolve('/login')}
				class="mt-5 block w-full rounded-md bg-[#5e81ac] px-4 py-2.5 text-center font-semibold text-white shadow-sm transition-colors hover:bg-[#81a1c1]"
				>Sign in</a
			>
		{:else}
			<form method="POST" class="space-y-5">
				<input type="hidden" name="code" value={code} />
				<label class="block">
					<span class="mb-2 block text-sm font-semibold">Login password</span>
					<input
						type="password"
						name="password"
						autocomplete="new-password"
						required
						minlength="12"
						bind:value={password}
						aria-describedby="setup-password-help"
						class={field}
					/>
					<span
						id="setup-password-help"
						class="mt-1.5 block text-xs {tooShort
							? 'text-[#bf616a]'
							: 'text-[#4c566a] dark:text-[#d8dee9]/70'}"
					>
						At least 12 characters. Everyone who has this password has full access to this host.
					</span>
				</label>
				<label class="block">
					<span class="mb-2 block text-sm font-semibold">Repeat the password</span>
					<input
						type="password"
						name="repeat"
						autocomplete="new-password"
						required
						bind:value={repeat}
						aria-invalid={differs ? 'true' : undefined}
						class={field}
					/>
					{#if differs}
						<span class="mt-1.5 block text-xs text-[#bf616a]">The passwords differ.</span>
					{/if}
				</label>

				{#if form?.message}
					<p class="text-sm font-medium text-[#bf616a]" role="alert">{form.message}</p>
				{:else if !code}
					<p class="text-sm text-[#4c566a] dark:text-[#d8dee9]/70" role="status">
						The setup code is missing. Open the complete link that the
						<code>devharbour</code> command printed.
					</p>
				{/if}

				<button
					type="submit"
					disabled={!ready}
					class="w-full rounded-md bg-[#5e81ac] px-4 py-2.5 font-semibold text-white shadow-sm transition-colors hover:bg-[#81a1c1] focus:ring-2 focus:ring-[#81a1c1] focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:ring-offset-[#2e3440]"
				>
					Save and open DevHarbour
				</button>
			</form>
		{/if}
	</section>
</main>

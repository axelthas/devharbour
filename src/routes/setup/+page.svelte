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
	<!-- same-origin, not no-referrer: no-referrer makes the browser send `Origin: null` with the
	     form, and the server then refuses the form as cross-site. A URL fragment is never in a referrer. -->
	<meta name="referrer" content="same-origin" />
</svelte:head>

<main
	class="flex min-h-screen items-center justify-center bg-[#eceff4] px-6 py-12 text-[#2e3440] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	<div
		class="grid w-full max-w-4xl gap-10 rounded-xl border border-[#d8dee9] bg-white px-6 py-10 shadow-xl md:grid-cols-2 md:px-12 dark:border-[#4c566a] dark:bg-[#3b4252]"
	>
		<section aria-labelledby="setup-title">
			<div class="flex items-center gap-2.5">
				<img src={brandIcon} alt="" aria-hidden="true" width="32" height="32" class="shrink-0" />
				<span class="font-semibold text-[#2e3440] dark:text-[#eceff4]"
					>Dev<span class="text-[#5e81ac] dark:text-[#88c0d0]">Harbour</span></span
				>
			</div>
			<h1
				id="setup-title"
				class="mt-6 text-3xl leading-tight font-semibold tracking-tight text-[#2e3440] dark:text-[#eceff4]"
			>
				{data.pending ? 'DevHarbour is running. Set a login password.' : 'This setup link is used.'}
			</h1>

			{#if !data.pending}
				<p class="mt-3 text-sm leading-relaxed" role="status">
					A setup link works once and for 24 hours. To get a new link, run
					<code class="rounded bg-[#e5e9f0] px-1.5 py-0.5 dark:bg-[#434c5e]"
						>devharbour reset-password</code
					>
					on the host.
				</p>
				<a
					href={resolve('/login')}
					class="mt-6 inline-block rounded-md bg-[#5e81ac] px-4 py-2.5 text-center font-semibold text-white shadow-sm transition-colors hover:bg-[#81a1c1]"
					>Sign in</a
				>
			{:else}
				<p class="mt-3 text-sm leading-relaxed text-[#4c566a] dark:text-[#d8dee9]/70">
					Everyone who signs in controls Docker and the terminals on this host. Use at least 12
					characters.
				</p>
				<form method="POST" class="mt-6 max-w-xs space-y-3">
					<input type="hidden" name="code" value={code} />
					<label class="block">
						<span class="mb-1.5 block text-sm font-semibold">Login password</span>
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
					</label>
					<label class="block">
						<span class="mb-1.5 block text-sm font-semibold">Repeat the password</span>
						<input
							type="password"
							name="repeat"
							autocomplete="new-password"
							required
							bind:value={repeat}
							aria-invalid={differs ? 'true' : undefined}
							class={field}
						/>
					</label>
					<p
						id="setup-password-help"
						class="text-xs tabular-nums {ready
							? 'text-[#4f7a35] dark:text-[#a3be8c]'
							: differs
								? 'text-[#bf616a]'
								: 'text-[#4c566a] dark:text-[#d8dee9]/70'}"
					>
						{ready
							? 'Ready'
							: password.length < 12
								? `${password.length} of 12 characters`
								: differs
									? 'The passwords differ.'
									: 'Repeat the password.'}
					</p>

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
						class="rounded-md bg-[#5e81ac] px-4 py-2.5 font-semibold text-white shadow-sm transition-colors hover:bg-[#81a1c1] focus:ring-2 focus:ring-[#81a1c1] focus:ring-offset-2 focus:outline-none active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
					>
						Start using DevHarbour
					</button>
				</form>
			{/if}
		</section>

		{#if data.pending}
			<section
				class="border-[#d8dee9] md:border-l md:pl-10 dark:border-[#4c566a]"
				aria-labelledby="setup-decided"
			>
				<h2 id="setup-decided" class="text-sm font-semibold text-[#2e3440] dark:text-[#eceff4]">
					Already decided for you
				</h2>
				<dl class="mt-3">
					{#each data.decided as [name, value] (name)}
						<div
							class="flex justify-between gap-4 border-b border-[#d8dee9] py-2.5 text-sm dark:border-[#4c566a]"
						>
							<dt class="shrink-0 text-[#4c566a] dark:text-[#d8dee9]/70">{name}</dt>
							<dd class="min-w-0 text-right break-words">{value}</dd>
						</div>
					{/each}
				</dl>
				<p class="mt-4 text-sm leading-relaxed text-[#4c566a] dark:text-[#d8dee9]/70">
					You change each one later in Settings, where it is explained. Nothing here needs an answer
					now.
				</p>
			</section>
		{/if}
	</div>
</main>

<script lang="ts">
	import brandIcon from '$lib/assets/favicon.svg';
	import type { ActionData, PageData } from './$types';

	interface Props {
		data: PageData;
		form: ActionData;
	}

	let { data, form }: Props = $props();
</script>

<svelte:head>
	<title>Sign in | DevHarbour</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main
	class="flex min-h-screen items-center justify-center bg-[#eceff4] px-6 py-12 text-[#2e3440] dark:bg-[#2e3440] dark:text-[#d8dee9]"
>
	<section class="w-full max-w-sm" aria-labelledby="login-title">
		<div class="mb-8 flex items-center gap-3">
			<img src={brandIcon} alt="" aria-hidden="true" width="56" height="56" class="shrink-0" />
			<div>
				<h1 id="login-title" class="text-xl font-bold text-[#2e3440] dark:text-[#eceff4]">
					<span>Dev</span><span class="text-[#5e81ac] dark:text-[#88c0d0]">Harbour</span>
				</h1>
				<p class="text-sm text-[#4c566a] dark:text-[#d8dee9]/70">
					Enter your password to continue.
				</p>
			</div>
		</div>

		{#if data.setupPending}
			<p
				class="mb-5 rounded-md border border-[#d8dee9] px-3 py-2.5 text-sm dark:border-[#4c566a]"
				role="status"
			>
				First start: no password is set. Open the setup link that the
				<code>devharbour</code> command printed. <code>devharbour reset-password</code> prints a new link.
			</p>
		{/if}

		<form method="POST" class="space-y-5">
			<input type="hidden" name="next" value={data.next} />
			<label class="block">
				<span class="mb-2 block text-sm font-semibold">Password</span>
				<input
					type="password"
					name="password"
					autocomplete="current-password"
					required
					aria-invalid={form?.message ? 'true' : undefined}
					aria-describedby={form?.message ? 'login-error' : undefined}
					class="w-full rounded-md border border-[#d8dee9] bg-white px-3 py-2.5 text-[#2e3440] shadow-sm outline-none focus:border-[#5e81ac] focus:ring-2 focus:ring-[#81a1c1]/40 dark:border-[#4c566a] dark:bg-[#3b4252] dark:text-[#eceff4]"
				/>
			</label>

			{#if form?.message}
				<p id="login-error" class="text-sm font-medium text-[#bf616a]" role="alert">
					{form.message}
				</p>
			{/if}

			<button
				type="submit"
				class="w-full rounded-md bg-[#5e81ac] px-4 py-2.5 font-semibold text-white shadow-sm transition-colors hover:bg-[#81a1c1] focus:ring-2 focus:ring-[#81a1c1] focus:ring-offset-2 focus:outline-none dark:ring-offset-[#2e3440]"
			>
				Sign in
			</button>
		</form>
	</section>
</main>

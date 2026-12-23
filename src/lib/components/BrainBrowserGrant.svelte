<script lang="ts">
	/**
	 * Grant Brain a signed-in DevHarbour browser. Screenshots and recordings are always included.
	 * Clicks, typing and navigation need a separate choice and an explicit acceptance, because
	 * they act as the operator. While a browser grant exists, Brain activity lists it instead.
	 */
	import { AppWindow, BrainCircuit, Loader2 } from 'lucide-svelte';
	import type { BrainAccess } from '$lib/brainAccess.svelte';
	import { durationLabel } from '$lib/brainAlerts';
	import {
		BRAIN_BROWSER_DEFAULT_SIZE,
		BRAIN_BROWSER_SIZES,
		BRAIN_GRANT_MINUTES,
		type BrainBrowserSize,
		type BrainGrantMinutes
	} from '$lib/brainTypes';
	import { errorMessage } from '$lib/requests';

	interface Props {
		access: BrainAccess;
	}

	let { access }: Props = $props();
	const uid = $props.id();
	const active = $derived((access.status?.grants ?? []).some((grant) => grant.kind === 'browser'));
	let open = $state(false);
	let minutes = $state<BrainGrantMinutes>(60);
	let startPath = $state('/');
	let size = $state<BrainBrowserSize>(BRAIN_BROWSER_DEFAULT_SIZE);
	let allowInput = $state(false);
	let accepted = $state(false);
	let working = $state(false);
	let failure = $state('');
	const canGrant = $derived(!working && startPath.startsWith('/') && (!allowInput || accepted));

	/** Open the browser for Brain and close the form when the grant exists. */
	async function grant(event: SubmitEvent) {
		event.preventDefault();
		if (!canGrant) return;
		working = true;
		failure = '';
		void access.enableNotifications();
		try {
			await access.grantBrowser({
				minutes,
				size: { width: size.width, height: size.height },
				startPath,
				allowInput,
				acceptRisks: allowInput && accepted
			});
			open = false;
			allowInput = false;
			accepted = false;
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			working = false;
		}
	}
</script>

{#if !active}
	<section
		aria-labelledby={`${uid}-title`}
		class="mb-4 rounded-lg border border-[#d8dee9] bg-white p-3 text-xs dark:border-[#4c566a] dark:bg-[#3b4252]"
		data-testid="brain-browser-grant"
	>
		<div class="flex flex-wrap items-center gap-2">
			<h3 id={`${uid}-title`} class="flex items-center gap-1.5 text-sm font-semibold">
				<AppWindow size={14} class="text-[#b48ead]" />DevHarbour browser
			</h3>
			{#if !open}
				<button
					type="button"
					onclick={() => (open = true)}
					class="ml-auto rounded-lg border border-[#d8dee9] px-2.5 py-1 font-medium transition-colors hover:bg-[#e5e9f0] dark:border-[#4c566a] dark:hover:bg-[#434c5e]"
				>
					Grant browser
				</button>
			{/if}
		</div>
		<p class="mt-1 text-[#4c566a] dark:text-[#d8dee9]/70">
			Brain sees DevHarbour in its own signed-in browser, for screenshots and recordings. It never
			receives your password or the session cookie.
		</p>
		{#if open}
			<form class="mt-3 grid gap-3" onsubmit={grant}>
				<label class="grid gap-1">
					<span class="font-semibold">Start page</span>
					<input
						bind:value={startPath}
						required
						maxlength="2048"
						spellcheck="false"
						class="rounded-md border border-[#d8dee9] bg-white px-2 py-1 font-mono dark:border-[#4c566a] dark:bg-[#2e3440]"
					/>
				</label>
				<fieldset>
					<legend class="mb-1 font-semibold">Screen size</legend>
					<div class="flex flex-wrap gap-1">
						{#each BRAIN_BROWSER_SIZES as option (option.width)}
							<label
								class="cursor-pointer rounded-lg border px-3 py-1 font-medium tabular-nums transition-colors has-focus-visible:ring-2 has-focus-visible:ring-[#88c0d0] {size ===
								option
									? 'border-[#b48ead] bg-[#b48ead]/15 text-[#2e3440] dark:text-[#eceff4]'
									: 'border-[#d8dee9] text-[#4c566a] hover:bg-[#e5e9f0] dark:border-[#4c566a] dark:text-[#d8dee9]/70 dark:hover:bg-[#434c5e]'}"
							>
								<input
									type="radio"
									name={`${uid}-size`}
									value={option}
									bind:group={size}
									class="sr-only"
								/>
								{option.width} × {option.height}
							</label>
						{/each}
					</div>
					<p class="mt-1 text-[#4c566a] dark:text-[#d8dee9]/70">
						Larger sizes make larger screenshots and recordings.
					</p>
				</fieldset>
				<fieldset>
					<legend class="mb-1 font-semibold">Expires after</legend>
					<div class="flex gap-1">
						{#each BRAIN_GRANT_MINUTES as option (option)}
							<label
								class="cursor-pointer rounded-lg border px-3 py-1 font-medium transition-colors has-focus-visible:ring-2 has-focus-visible:ring-[#88c0d0] {minutes ===
								option
									? 'border-[#b48ead] bg-[#b48ead]/15 text-[#2e3440] dark:text-[#eceff4]'
									: 'border-[#d8dee9] text-[#4c566a] hover:bg-[#e5e9f0] dark:border-[#4c566a] dark:text-[#d8dee9]/70 dark:hover:bg-[#434c5e]'}"
							>
								<input
									type="radio"
									name={`${uid}-minutes`}
									value={option}
									bind:group={minutes}
									class="sr-only"
								/>
								{durationLabel(option)}
							</label>
						{/each}
					</div>
				</fieldset>
				<label class="flex items-start gap-2">
					<input
						type="checkbox"
						bind:checked={allowInput}
						class="mt-0.5 rounded border-[#7b8292] text-[#805a83]"
					/>
					<span>Allow clicks, typing and page navigation</span>
				</label>
				{#if allowInput}
					<label
						class="flex items-start gap-2 rounded-md border border-[#bf616a]/40 bg-[#bf616a]/10 p-2 text-[#9c3d46] dark:text-[#e8a3aa]"
					>
						<input
							type="checkbox"
							bind:checked={accepted}
							class="mt-0.5 rounded border-[#bf616a] text-[#bf616a]"
						/>
						<span>
							Input acts as you. Brain can use every DevHarbour control, including terminals,
							container actions and Settings.
						</span>
					</label>
				{/if}
				<p class="text-[#4c566a] dark:text-[#d8dee9]/60">
					The browser loads only DevHarbour and its services. Screenshots show everything on the
					page. Revoking the grant closes the browser and ends its sign-in.
				</p>
				{#if failure}
					<p role="alert" class="text-[#bf616a]">{failure}</p>
				{/if}
				<div class="flex justify-end gap-2">
					<button
						type="button"
						onclick={() => (open = false)}
						class="rounded-lg border border-[#d8dee9] px-3 py-1.5 font-medium transition-colors hover:bg-[#e5e9f0] dark:border-[#4c566a] dark:hover:bg-[#434c5e]"
					>
						Cancel
					</button>
					<button
						type="submit"
						disabled={!canGrant}
						class="flex items-center gap-1.5 rounded-lg bg-[#b48ead] px-3 py-1.5 font-medium text-[#2e3440] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
					>
						{#if working}
							<Loader2 size={12} class="animate-spin" />Opening browser…
						{:else}
							<BrainCircuit size={12} />Grant for {durationLabel(minutes)}
						{/if}
					</button>
				</div>
			</form>
		{/if}
	</section>
{/if}

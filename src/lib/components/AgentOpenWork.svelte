<!--
	Sign in to OpenWork from the Agent. OpenCode runs the opencode-openwork device-code flow:
	the operator opens the link on any device and confirms the code; OpenCode finishes on its own.
	This panel polls the attempt and reports when the OpenWork models are available.
-->
<script lang="ts">
	import { Check, Copy, ExternalLink, KeyRound, X } from 'lucide-svelte';
	import { errorMessage, requestJson } from '$lib/requests';

	interface Props {
		onDone: () => void;
		onDismiss: () => void;
	}
	let { onDone, onDismiss }: Props = $props();
	let attempt = $state<{ attempt: string; url: string; instructions: string; expires?: number }>();
	let phase = $state<'idle' | 'starting' | 'waiting' | 'done' | 'failed'>('idle');
	let message = $state('');
	let copied = $state(false);

	/** The confirmation code from the instructions, for example 5LNJ-FDZN. */
	const code = $derived(attempt?.instructions.match(/[A-Z0-9]{4}-[A-Z0-9]{4}/)?.[0] ?? '');

	/** Start a device-code sign-in through the dashboard OpenCode server. */
	async function start() {
		phase = 'starting';
		message = '';
		try {
			attempt = await requestJson('/api/ai/chat', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'openworkLogin' })
			});
			phase = 'waiting';
		} catch (cause) {
			phase = 'failed';
			message = errorMessage(cause);
		}
	}

	/** Stop waiting and cancel the attempt in OpenCode. */
	async function cancel() {
		const current = attempt;
		attempt = undefined;
		phase = 'idle';
		if (!current) return;
		await requestJson('/api/ai/chat', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'openworkCancel', attempt: current.attempt })
		}).catch(() => undefined);
	}

	/** Copy the confirmation code. */
	async function copy() {
		try {
			await navigator.clipboard.writeText(code);
			copied = true;
			setTimeout(() => (copied = false), 1400);
		} catch {
			copied = false;
		}
	}

	// Poll the attempt every 2 s while it waits for approval.
	$effect(() => {
		if (phase !== 'waiting' || !attempt) return;
		const id = attempt.attempt;
		const timer = setInterval(async () => {
			try {
				const result = await requestJson<{ status: string; message?: string }>(
					`/api/ai/chat?action=openworkAttempt&attempt=${encodeURIComponent(id)}`
				);
				if (result.status === 'complete') {
					phase = 'done';
					onDone();
				} else if (result.status !== 'pending') {
					phase = 'failed';
					message =
						result.status === 'expired'
							? 'The code expired. Start again.'
							: (result.message ?? 'OpenWork did not complete the sign-in.');
				}
			} catch (cause) {
				phase = 'failed';
				message = errorMessage(cause);
			}
		}, 2000);
		return () => clearInterval(timer);
	});
</script>

<div
	class="rounded-xl border border-[#b48ead]/40 bg-[#b48ead]/10 px-4 py-3 text-sm"
	role="region"
	aria-label="OpenWork sign-in"
	data-openwork-signin
>
	<div class="flex items-start gap-3">
		<KeyRound size={16} class="mt-0.5 shrink-0 text-[#b48ead]" />
		<div class="min-w-0 flex-1 space-y-2">
			{#if phase === 'done'}
				<p class="font-medium">Signed in to OpenWork. Your OpenWork models load now.</p>
			{:else if phase === 'waiting' && attempt}
				<p class="font-medium">Confirm this code in OpenWork</p>
				<div class="flex flex-wrap items-center gap-2">
					<span
						class="rounded-lg bg-[#2e3440]/10 px-3 py-1 font-mono text-base tracking-widest dark:bg-[#2e3440]"
						data-openwork-code>{code || attempt.instructions}</span
					>
					{#if code}
						<button
							type="button"
							class="flex h-8 items-center gap-1.5 rounded-lg px-2 hover:bg-[#b48ead]/15"
							onclick={copy}
							>{#if copied}<Check size={14} />Copied{:else}<Copy size={14} />Copy{/if}</button
						>
					{/if}
					<!-- eslint-disable svelte/no-navigation-without-resolve -- external OpenWork page -->
					<a
						href={attempt.url}
						target="_blank"
						rel="noopener noreferrer"
						class="flex h-8 items-center gap-1.5 rounded-lg bg-[#5e81ac] px-3 font-medium text-white hover:bg-[#4c6f99]"
						><ExternalLink size={14} />Open sign-in page</a
					>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</div>
				<p class="opacity-70">
					Sign in with your Tern Google account, choose the Tern organization and approve. Waiting
					for approval…
				</p>
			{:else}
				<p class="font-medium">Sign in to OpenWork to use your organization's models</p>
				<p class="opacity-70">
					OpenCode connects once and keeps the sign-in in the DevHarbour AI volume.
				</p>
				{#if phase === 'failed'}<p class="text-[#bf616a]" role="alert">{message}</p>{/if}
				<button
					type="button"
					class="flex h-8 items-center gap-1.5 rounded-lg bg-[#5e81ac] px-3 font-medium text-white hover:bg-[#4c6f99] disabled:opacity-50"
					disabled={phase === 'starting'}
					onclick={start}>{phase === 'starting' ? 'Starting…' : 'Sign in to OpenWork'}</button
				>
			{/if}
		</div>
		<button
			type="button"
			class="grid size-7 shrink-0 place-items-center rounded-md hover:bg-[#b48ead]/15"
			aria-label={phase === 'waiting' ? 'Cancel sign-in' : 'Close'}
			onclick={() => (phase === 'waiting' ? void cancel() : onDismiss())}><X size={14} /></button
		>
	</div>
</div>

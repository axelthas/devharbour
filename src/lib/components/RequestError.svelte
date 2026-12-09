<script lang="ts">
	import { resolve } from '$app/paths';
	import { CircleAlert, X } from 'lucide-svelte';
	import { untrack } from 'svelte';
	import { SESSION_EXPIRED } from '$lib/requests';
	import { useNotices } from '$lib/notices.svelte';

	interface Props {
		message: string;
		onRetry?: () => void;
		source?: string;
	}
	let { message, onRetry, source = 'Request' }: Props = $props();
	let dismissed = $state('');
	const notices = useNotices();
	const expired = $derived(message.includes(SESSION_EXPIRED));
	$effect(() => {
		const text = message;
		const origin = source;
		dismissed = '';
		if (text) untrack(() => notices?.record(text, origin));
	});
</script>

{#if message && dismissed !== message}
	<div
		role="alert"
		class="my-2 flex items-start gap-2 rounded-lg border border-[#bf616a]/40 bg-[#bf616a]/10 p-2.5 text-sm"
	>
		<CircleAlert
			size={16}
			class="mt-0.5 shrink-0 text-[#963c46] dark:text-[#e3969e]"
			aria-hidden="true"
		/>
		<div class="min-w-0 flex-1 break-words">
			<span>{message}</span>
			{#if expired}
				<a class="ml-2 font-medium underline underline-offset-2" href={resolve('/login')}
					>Sign in again</a
				>
			{:else if onRetry}
				<button
					type="button"
					class="ml-2 font-medium underline underline-offset-2"
					onclick={onRetry}>Retry</button
				>
			{/if}
		</div>
		{#if !expired}
			<button
				type="button"
				aria-label="Dismiss error"
				title="Dismiss error"
				class="shrink-0 rounded p-0.5 hover:bg-[#bf616a]/20"
				onclick={() => (dismissed = message)}><X size={16} /></button
			>
		{/if}
	</div>
{/if}

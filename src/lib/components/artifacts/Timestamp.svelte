<script lang="ts">
	import { onMount } from 'svelte';

	/**
	 * Show a date and time. The server and the first browser render use UTC so hydration
	 * matches; the browser then switches to the viewer's local time zone.
	 */
	let { value, dateOnly = false }: { value: string | number | undefined; dateOnly?: boolean } =
		$props();
	let local = $state(false);
	const date = $derived(value === undefined || value === '' ? undefined : new Date(value));
	const valid = $derived(date !== undefined && !Number.isNaN(date.getTime()));
	const text = $derived.by(() => {
		if (!valid || !date) return 'Unknown';
		const options: Intl.DateTimeFormatOptions = dateOnly
			? { dateStyle: 'medium' }
			: { dateStyle: 'medium', timeStyle: 'short' };
		if (!local)
			return `${new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date)}${dateOnly ? '' : ' UTC'}`;
		return new Intl.DateTimeFormat('en-GB', options).format(date);
	});

	onMount(() => {
		local = true;
	});
</script>

<time
	datetime={valid && date ? date.toISOString() : undefined}
	title={valid && date ? date.toISOString() : undefined}>{text}</time
>

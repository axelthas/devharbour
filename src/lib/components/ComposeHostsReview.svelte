<script lang="ts">
	import {
		hostsAction,
		hostsStatus,
		type HostsReview,
		type HostsSource
	} from '$lib/composeHostsClient';
	import { errorMessage, latestRequest } from '$lib/requests';

	interface Props {
		id: string;
		network: string;
		initialSource?: string;
		onChanged?: () => void;
		writing?: boolean;
	}
	let { id, network, initialSource, onChanged, writing = $bindable(false) }: Props = $props();
	let sources = $state<HostsSource[]>([]);
	let selected = $state('');
	let review = $state<HostsReview>();
	let loading = $state(true);
	let previewing = $state(false);
	let active = $state(false);
	let failure = $state('');
	let message = $state('');
	let retry = $state(0);
	const load = latestRequest();
	const preview = latestRequest();
	const source = $derived(sources.find((item) => item.id === selected));
	const total = $derived((review?.changes.length ?? 0) + (review?.additions.length ?? 0));
	const segments = $derived(
		review
			? [
					{ count: review.unchanged.length, tone: 'bg-[#4c566a]' },
					{ count: review.additions.length, tone: 'bg-[#a3be8c]' },
					{ count: review.changes.length, tone: 'bg-[#ebcb8b]' }
				]
			: []
	);

	$effect(() => {
		const target = id;
		const attachedNetwork = network;
		const preferred = initialSource;
		loading = true;
		void load
			.run(
				(signal) => hostsStatus(target, signal),
				(data) => {
					sources = data.sources.filter((item) => item.network === attachedNetwork);
					active = data.active && (!data.activeNetwork || data.activeNetwork === attachedNetwork);
					const suggested = preferred || data.importSource?.sourceId;
					selected = sources.some((item) => item.id === suggested) ? (suggested ?? '') : '';
					if (!selected && sources.length === 1) selected = sources[0].id;
					loading = false;
				}
			)
			.catch((cause) => {
				loading = false;
				failure = errorMessage(cause);
			});
		return load.cancel;
	});

	$effect(() => {
		const target = id;
		const picked = source;
		void retry;
		review = undefined;
		if (!picked) {
			previewing = false;
			return;
		}
		previewing = true;
		failure = '';
		message = '';
		void preview
			.run(
				(signal) =>
					hostsAction<HostsReview>(
						target,
						{
							action: 'preview',
							source: picked.id,
							network: picked.networkId
						},
						signal
					),
				(data) => {
					review = data;
					previewing = false;
				}
			)
			.catch((cause) => {
				previewing = false;
				failure = errorMessage(cause);
			});
		return preview.cancel;
	});

	/** Apply exactly the shown revision, or remove the managed overlay. Never retry a write. */
	async function write(action: 'apply' | 'remove') {
		if (
			writing ||
			previewing ||
			(action === 'apply' && (!source || !review || review.noWrite || !total))
		)
			return;
		if (
			action === 'remove' &&
			!confirm('Remove the imported hosts mappings and restore the original entries?')
		)
			return;
		writing = true;
		failure = '';
		message = '';
		try {
			const result = await hostsAction<{ active: boolean }>(id, {
				action,
				source: source?.id,
				network: source?.networkId,
				revision: review?.revision,
				replace: Boolean(review?.changes.length)
			});
			active = result.active;
			message = active ? 'Hosts mappings applied.' : 'Original hosts mappings restored.';
			onChanged?.();
			window.dispatchEvent(new Event(`devharbour:hosts:${id}`));
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			review = undefined;
			writing = false;
		}
	}
</script>

<div class="space-y-4 text-sm">
	<p>
		Review the selected container’s effective <code>/etc/hosts</code>. Docker DNS aliases are not
		copied.
	</p>
	{#if loading}<p role="status">Finding running sources…</p>{:else}
		<label class="flex flex-col gap-1">
			Source container
			<select
				bind:value={selected}
				disabled={writing}
				class="rounded border border-[#4c566a] bg-[#eceff4] p-2 dark:bg-[#2e3440]"
			>
				<option value=""
					>{sources.length
						? 'Choose a running source'
						: 'No running Compose sources on this network'}</option
				>
				{#each sources as item (item.id)}
					<option value={item.id}>{item.project} / {item.service} ({item.name})</option>
				{/each}
			</select>
		</label>
	{/if}
	{#if previewing && source}<p role="status">Comparing hosts mappings…</p>{/if}
	{#if failure}<p role="alert" class="text-[#bf616a]">{failure}</p>{/if}
	{#if message}<p role="status">{message}</p>{/if}
	{#if review}
		<div
			class="flex flex-wrap gap-x-4 gap-y-1 rounded-lg border border-[#4c566a]/40 p-3"
			aria-label="Hosts diff summary"
		>
			{#if segments.some((segment) => segment.count)}
				<div aria-hidden="true" class="mb-1 flex h-1.5 w-full gap-px overflow-hidden rounded-full">
					{#each segments as segment (segment.tone)}
						{#if segment.count}<div
								class="min-w-1 {segment.tone}"
								style:flex-grow={segment.count}
							></div>{/if}
					{/each}
				</div>
			{/if}

			<span><strong>{review.unchanged.length}</strong> already match</span>
			<span><strong>{review.additions.length}</strong> new</span>
			<span><strong>{review.changes.length}</strong> to replace</span>
			<span><strong>{review.skipped.length}</strong> rows skipped</span>
		</div>
		{#if review.noWrite || !total}
			<p role="status">
				{review.unchanged.length
					? 'No hosts changes to apply.'
					: 'No eligible hosts mappings found.'}
			</p>
		{/if}
		{#if review.changes.length && !review.noWrite}
			<section aria-label="Mappings that change">
				<h3 class="font-semibold">Replace existing mappings</h3>
				<ul class="divide-y divide-[#4c566a]/30">
					{#each review.changes as row (row.name)}
						<li class="grid gap-1 py-2 font-mono text-xs break-all">
							<strong>{row.name}</strong>
							<span>Current: {row.before.join(', ')}</span>
							<span>New: {row.after.join(', ') || 'no entry'}</span>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		{#if review.additions.length && !review.noWrite}
			<details open={review.additions.length <= 6}>
				<summary class="cursor-pointer font-semibold"
					>New mappings ({review.additions.length})</summary
				>
				<ul class="space-y-1 py-2 font-mono text-xs break-all">
					{#each review.additions as row (row.name)}<li>
							{row.name}: {row.addresses.join(', ')}
						</li>{/each}
				</ul>
			</details>
		{/if}
		{#if review.skipped.length}
			<details>
				<summary class="cursor-pointer font-semibold"
					>Skipped rows ({review.skipped.length})</summary
				>
				<ul class="space-y-1 py-2 font-mono text-xs break-all">
					{#each review.skipped as row, index (`${index}:${row}`)}<li>{row}</li>{/each}
				</ul>
			</details>
		{/if}
		{#if review.unchanged.length}
			<details>
				<summary class="cursor-pointer">Matching mappings ({review.unchanged.length})</summary>
				<ul class="space-y-1 py-2 font-mono text-xs break-all">
					{#each review.unchanged as row (row.name)}<li>
							{row.name}: {row.addresses.join(', ')}
						</li>{/each}
				</ul>
			</details>
		{/if}
	{/if}
	<div
		class="flex flex-wrap items-center justify-end gap-2 [&>button]:rounded-lg [&>button]:px-3 [&>button]:py-2 [&>button:disabled]:opacity-50"
	>
		{#if source}<button
				type="button"
				disabled={writing || previewing}
				class="border border-[#4c566a]/50"
				onclick={() => retry++}>Check source again</button
			>{/if}
		{#if active}<button
				type="button"
				disabled={writing || previewing}
				class="border border-[#4c566a]/50"
				onclick={() => void write('remove')}>Remove import</button
			>{/if}
		{#if review && !review.noWrite && total}
			<button
				type="button"
				disabled={writing}
				class="bg-[#5e81ac] font-semibold text-white"
				onclick={() => void write('apply')}
			>
				{writing ? 'Working…' : `Apply ${total} ${total === 1 ? 'change' : 'changes'}`}
			</button>
		{/if}
	</div>
</div>

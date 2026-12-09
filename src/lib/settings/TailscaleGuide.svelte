<script lang="ts">
	/**
	 * Guided Tailscale setup and overview. Before Tailscale access is on, the panel checks
	 * the host and gives the fix for each failed check. Afterwards it states what DevHarbour
	 * serves and lists every Serve and Funnel route of the host.
	 */
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { Check, Copy, Globe, Loader, Lock, RefreshCw, X } from 'lucide-svelte';

	interface CheckItem {
		id: string;
		label: string;
		ok: boolean;
		detail: string;
		command?: string;
		link?: string;
	}
	interface RouteRow {
		port: number;
		host: string;
		path: string;
		target: string;
		reach: 'tailnet' | 'internet';
		owner: 'devharbour' | 'you';
		purpose: string;
	}
	interface Overview {
		enabled: boolean;
		checks: CheckItem[];
		ready: boolean;
		suggestedOrigin: string;
		dashboard?: { state: string; url: string; message: string };
		routes: RouteRow[];
	}
	interface Props {
		/** True when the unsaved settings already select Tailscale access. */
		selected: boolean;
		/** Select Tailscale access with this address in the unsaved settings. */
		onEnable: (origin: string) => void;
	}
	let { selected, onEnable }: Props = $props();

	let overview = $state<Overview | null>(null);
	let loading = $state(false);
	let error = $state('');
	let copied = $state('');

	/** Read the checks and routes. The check can start a short helper container. */
	async function load() {
		loading = true;
		error = '';
		try {
			const response = await fetch(resolve('/api/tailscale'), { cache: 'no-store' });
			if (!response.ok) throw new Error();
			overview = await response.json();
		} catch {
			error = 'The Tailscale state could not be read. Check your login and try again.';
		} finally {
			loading = false;
		}
	}
	onMount(() => void load());

	async function copy(command: string) {
		try {
			await navigator.clipboard.writeText(command);
			copied = command;
			setTimeout(() => (copied = ''), 2000);
		} catch {
			/* The command stays visible for manual copy. */
		}
	}
</script>

<div class="guide" data-testid="tailscale-guide">
	<div class="head">
		<div>
			<strong>
				{#if overview?.enabled}Tailscale access is on
				{:else if selected}Tailscale access is selected, not applied yet
				{:else}Tailscale access is off{/if}
			</strong>
			<p>
				{#if overview?.enabled}
					{overview.dashboard?.message ??
						'DevHarbour serves itself on its Tailscale address each time it starts.'}
				{:else}
					With Tailscale access, your own devices open DevHarbour and the services of your
					containers over private HTTPS. DevHarbour then operates Tailscale Serve for you: it serves
					itself on HTTPS port 443 at each start and removes the route when it stops.
				{/if}
			</p>
		</div>
		<button type="button" onclick={() => void load()} disabled={loading}>
			{#if loading}<Loader size={14} class="animate-spin" />{:else}<RefreshCw size={14} />{/if}
			Check again
		</button>
	</div>

	{#if error}<p class="problem" role="alert">{error}</p>{/if}
	{#if !overview && loading}<p class="dim" role="status">Checking Tailscale on the host…</p>{/if}

	{#if overview}
		<ol class="checks" aria-label="Tailscale checks">
			{#each overview.checks as check (check.id)}
				<li class:ok={check.ok}>
					<span class="mark" aria-hidden="true"
						>{#if check.ok}<Check size={14} />{:else}<X size={14} />{/if}</span
					>
					<div>
						<span class="label">{check.label}</span>
						<span class="sr-only">{check.ok ? 'passed' : 'failed'}</span>
						<p>{check.detail}</p>
						{#if check.command}
							<div class="command">
								<code>{check.command}</code>
								<button type="button" onclick={() => void copy(check.command!)}>
									<Copy size={13} />{copied === check.command ? 'Copied' : 'Copy'}
								</button>
							</div>
						{/if}
						{#if check.link}
							<a href={check.link} target="_blank" rel="noreferrer external">{check.link}</a>
						{/if}
					</div>
				</li>
			{/each}
		</ol>

		{#if !overview.enabled && !selected}
			<div class="enable">
				<p>
					{#if overview.ready}
						The host is ready. DevHarbour will be at <code>{overview.suggestedOrigin}</code>. This
						is one Recreate: Tailscale access uses the network of the host and its Tailscale
						service.
					{:else}
						Correct the failed checks, then select Check again.
					{/if}
				</p>
				<button
					type="button"
					class="primary"
					disabled={!overview.ready}
					onclick={() => onEnable(overview!.suggestedOrigin)}>Turn on Tailscale access</button
				>
			</div>
		{:else if !overview.enabled}
			<p class="dim">
				Select Save &amp; recreate in the bar below to apply. To cancel, select Discard.
			</p>
		{/if}

		<h3>Everything that this host serves through Tailscale</h3>
		{#if overview.routes.length === 0}
			<p class="dim">
				{overview.checks[0]?.ok ? 'No Serve or Funnel route exists.' : 'Not available.'}
			</p>
		{:else}
			<div class="table">
				<table>
					<thead>
						<tr><th>HTTPS port</th><th>Serves</th><th>Reach</th><th>Made by</th></tr>
					</thead>
					<tbody>
						{#each overview.routes as row (`${row.host}:${row.port}${row.path}`)}
							<tr>
								<td><code>{row.port}{row.path && row.path !== '/' ? row.path : ''}</code></td>
								<td
									>{#if row.purpose}{row.purpose}<br />{/if}<code>{row.target}</code></td
								>
								<td>
									{#if row.reach === 'internet'}
										<span class="reach public"><Globe size={13} />Internet (Funnel)</span>
									{:else}
										<span class="reach"><Lock size={13} />Your tailnet</span>
									{/if}
								</td>
								<td>{row.owner === 'devharbour' ? 'DevHarbour' : 'You'}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="dim">
				DevHarbour changes only the routes that it made. It removes them when it stops.
			</p>
		{/if}
	{/if}
</div>

<style>
	.guide {
		display: grid;
		gap: 0.9rem;
		padding: var(--s-pad, 1.2rem);
		border-bottom: 1px solid var(--settings-edge);
	}
	.head {
		display: flex;
		gap: 1rem;
		align-items: flex-start;
		justify-content: space-between;
	}
	p {
		margin: 0.25rem 0 0;
		font-size: var(--s-help, 0.875rem);
		color: var(--settings-dim);
	}
	h3 {
		margin: 0.5rem 0 0;
		font-size: 0.875rem;
		font-weight: 600;
	}
	button {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		white-space: nowrap;
		min-height: var(--s-button-h, 2.4rem);
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
		padding: var(--s-button-pad, 0.45rem 0.75rem);
		background: var(--s-button-bg, transparent);
		color: var(--s-button-fg, inherit);
		font-size: var(--s-button-text, inherit);
		font-weight: var(--s-button-weight, 400);
		cursor: pointer;
	}
	button:hover:not(:disabled) {
		background: var(--s-button-hover, transparent);
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.primary {
		background: #88c0d0;
		border-color: #88c0d0;
		color: #2e3440;
		font-weight: 600;
	}
	.primary:hover:not(:disabled) {
		background: #81a1c1;
	}
	.checks {
		display: grid;
		gap: 0.6rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.checks li {
		display: flex;
		gap: 0.6rem;
	}
	.mark {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.35rem;
		height: 1.35rem;
		border-radius: 100%;
		color: #bf616a;
		background: #bf616a22;
	}
	.ok .mark {
		color: #a3be8c;
		background: #a3be8c22;
	}
	.label {
		font-weight: 600;
		font-size: 0.875rem;
	}
	.command {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.4rem;
	}
	code {
		font-family: ui-monospace, monospace;
		font-size: 0.8rem;
		overflow-wrap: anywhere;
	}
	.command code {
		padding: 0.35rem 0.55rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.35rem;
		background: var(--settings-bg);
	}
	a {
		font-size: 0.8rem;
		color: var(--settings-accent);
		text-decoration: underline;
	}
	.enable {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.8rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
	}
	.enable p {
		margin: 0;
		flex: 1 1 16rem;
	}
	.dim {
		color: var(--settings-dim);
		font-size: 0.8rem;
	}
	.problem {
		color: #bf616a;
	}
	.table {
		overflow-x: auto;
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--s-control-text, 0.85rem);
	}
	th,
	td {
		padding: 0.5rem 0.7rem;
		text-align: left;
		vertical-align: top;
		border-bottom: 1px solid var(--settings-edge);
	}
	th {
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--settings-dim);
	}
	tr:last-child td {
		border-bottom: 0;
	}
	.reach {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		white-space: nowrap;
	}
	.public {
		color: #d08770;
		font-weight: 600;
	}
</style>

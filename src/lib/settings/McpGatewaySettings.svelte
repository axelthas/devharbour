<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import type { GatewayConnection, GatewayProbe } from './mcpGateway';
	let rows = $state<GatewayConnection[]>([]);
	let loading = $state(true);
	let failure = $state(false);
	let checking = $state('');
	let results = $state<Record<string, GatewayProbe | 'error'>>({});
	onMount(() => {
		void reload();
	});
	/** List host-defined connections without contacting an upstream. */
	async function reload() {
		loading = true;
		failure = false;
		results = {};
		try {
			const response = await fetch(resolve('/api/settings/mcp-gateway'));
			if (!response.ok) throw new Error();
			rows = await response.json();
		} catch {
			failure = true;
		} finally {
			loading = false;
		}
	}
	/** Discover tools without changing the active MCP catalog. */
	async function probe(id: string) {
		checking = id;
		try {
			const response = await fetch(resolve('/api/settings/mcp-gateway'), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id })
			});
			if (!response.ok) throw new Error();
			const result: GatewayProbe = await response.json();
			results = { ...results, [id]: result };
		} catch {
			results = { ...results, [id]: 'error' };
		} finally {
			checking = '';
		}
	}
</script>

<div class="gateway">
	<div class="heading">
		<strong>Upstream connections</strong><button
			type="button"
			onclick={reload}
			disabled={loading || !!checking}>Reload list</button
		>
	</div>
	<p>
		DevHarbour serves approved tools on its existing <code>/mcp</code> endpoint. Connections and
		allowlists are managed on the host in <code>mcp-upstreams.json</code>.
	</p>
	{#if loading}<p role="status">Loading connections…</p>
	{:else if failure}<p role="alert">Could not read the gateway configuration.</p>
	{:else if rows.length === 0}<p>No upstream connections configured.</p>
	{:else}
		{#each rows as row (row.id)}
			{@const result = Object.hasOwn(results, row.id) ? results[row.id] : undefined}
			<section>
				<div class="heading">
					<strong><code>{row.id}</code></strong><button
						type="button"
						onclick={() => probe(row.id)}
						disabled={!!checking}>{checking === row.id ? 'Testing…' : 'Test connection'}</button
					>
				</div>
				<p>
					{row.enabled ? 'Enabled on host' : 'Disabled'} · {row.audiences
						.map((audience) => (audience === 'local' ? 'Local AI' : 'Remote MCP'))
						.join(', ') || 'No listeners approved'}
				</p>
				<p>Allowlist: <code>{row.allowed.join(', ') || 'No tools approved'}</code></p>
				{#if result === 'error'}<p role="alert">
						Connection test failed. Check the host configuration, TLS, and upstream service.
					</p>
				{:else if result}<div role="status">
						<p>Connected. {result.tools.length} tools discovered. Nothing was applied.</p>
						<ul>
							{#each result.tools as tool (tool)}<li><code>{row.id}__{tool}</code></li>{/each}
						</ul>
					</div>{/if}
			</section>
		{/each}
	{/if}
</div>

<style>
	.gateway {
		border: 1px solid var(--settings-edge);
		background: var(--settings-surface);
		border-radius: 0.75rem;
		padding: var(--s-pad, 1.2rem);
	}
	.heading {
		display: flex;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	section {
		border-top: 1px solid var(--settings-edge);
		margin-top: 0.75rem;
		padding-top: 0.75rem;
	}
	p {
		color: var(--settings-dim);
		margin: 0.35rem 0;
	}
	code {
		overflow-wrap: anywhere;
	}
	ul {
		margin-top: 0.5rem;
		max-height: 14rem;
		overflow: auto;
	}
	button {
		border: 1px solid var(--settings-edge);
		color: var(--s-button-fg, inherit);
		background: var(--s-button-bg, transparent);
		padding: 0.35rem 0.75rem;
		border-radius: 0.5rem;
	}
	button:disabled {
		opacity: 0.5;
	}
	button:focus-visible {
		outline: 2px solid var(--settings-accent);
		outline-offset: 2px;
	}
</style>

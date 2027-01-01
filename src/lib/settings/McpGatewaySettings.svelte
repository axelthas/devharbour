<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import {
		addedRemoteTools,
		type GatewaySettingsView,
		type GatewayConnection,
		type GatewayConnectionDetails,
		type GatewayProbe
	} from './mcpGateway';
	let rows = $state<GatewayConnection[]>([]);
	let adding = $state(false);
	let editing = $state(false);
	let detailsRevision = $state('');
	let connectionId = $state('');
	let connectionUrl = $state('');
	let auth = $state<'none' | 'basic' | 'bearer' | 'oauth'>('none');
	let username = $state('');
	let issuer = $state('');
	let clientId = $state('');
	let scope = $state('');
	let signingIn = $state(false);
	let oauthError = $state('');
	let credential = $state('');
	let revision = $state('');
	let editable = $state(false);
	let draft = $state<GatewayConnection | null>(null);
	let saving = $state(false);
	let notice = $state('');
	let saveError = $state('');
	let reviewing = $state(false);
	let remoteAdditions = $derived(
		draft ? addedRemoteTools(rows.find((row) => row.id === draft?.id) ?? draft, draft) : []
	);
	let loading = $state(true);
	let failure = $state(false);
	let checking = $state('');
	let results = $state<Record<string, GatewayProbe | 'error'>>({});
	onMount(() => {
		void reload();
		void completeSignIn();
	});
	/** List host-defined connections without contacting an upstream. */
	async function reload() {
		loading = true;
		failure = false;
		results = {};
		try {
			const response = await fetch(resolve('/api/settings/mcp-gateway'));
			if (!response.ok) throw new Error();
			receive(await response.json());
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
	/** Update the display and concurrency version from one server response. */
	function receive(view: GatewaySettingsView) {
		rows = view.connections;
		revision = view.revision;
		editable = view.editable;
	}
	/** Open a blank connection form. */
	function beginAdd() {
		adding = true;
		editing = false;
		connectionId = '';
		connectionUrl = '';
		auth = 'none';
		username = '';
		issuer = '';
		clientId = '';
		scope = '';
		credential = '';
		notice = '';
		saveError = '';
	}

	/** Open the shared form with non-secret details and a blank replacement credential. */
	async function editConnection(id: string) {
		beginAdd();
		editing = true;
		connectionId = id;
		saving = true;
		try {
			const response = await fetch(
				`${resolve('/api/settings/mcp-gateway')}?${new URLSearchParams({ edit: id })}`
			);
			if (!response.ok) throw new Error();
			const details: GatewayConnectionDetails = await response.json();
			connectionUrl = details.url;
			auth = details.auth;
			username = details.username ?? '';
			issuer = details.oauth?.issuer ?? '';
			clientId = details.oauth?.clientId ?? '';
			scope = details.oauth?.scope ?? '';
			detailsRevision = details.revision;
		} catch {
			adding = false;
			notice = '';
			saveError = 'Connection details could not be loaded.';
		} finally {
			saving = false;
		}
	}

	/** Save the connection with all tool access off. */
	async function saveConnection() {
		if (saving) return;
		saving = true;
		saveError = '';
		try {
			const response = await fetch(resolve('/api/settings/mcp-gateway'), {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					action: editing ? 'edit' : 'add',
					id: connectionId.trim(),
					url: connectionUrl.trim(),
					auth,
					username: auth === 'basic' ? username.trim() : undefined,
					credential:
						(auth === 'basic' || auth === 'bearer') && (!editing || credential)
							? credential
							: undefined,
					oauth:
						auth === 'oauth'
							? { issuer: issuer.trim(), clientId: clientId.trim(), scope: scope.trim() }
							: undefined,
					revision: editing ? detailsRevision : revision
				})
			});
			const body = await response.json();
			if (!response.ok) {
				saveError = body.message || 'Connection could not be saved.';
				return;
			}
			const changed = editing && body.revision !== detailsRevision;
			receive(body);
			results = {};
			credential = '';
			adding = false;
			notice = editing
				? changed
					? 'Changes saved. Test the connection before enabling tool access again.'
					: 'No changes to save.'
				: auth === 'oauth'
					? `${connectionId.trim()} added. Select Sign in to OAuth to connect.`
					: `${connectionId.trim()} added. Test the connection to discover tools. No tools are exposed.`;
		} catch {
			saveError = 'Connection could not be saved.';
		} finally {
			saving = false;
		}
	}

	const oauthSessionKey = 'devharbour.mcp-oauth.connection';

	/** Request the validated provider sign-in URL for this connection. */
	async function signIn(id: string) {
		signingIn = true;
		oauthError = '';
		try {
			const response = await fetch(resolve('/api/settings/mcp-gateway/oauth'), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'start', id })
			});
			const body = await response.json();
			if (!response.ok) {
				oauthError = body.message;
				return;
			}
			sessionStorage.setItem(oauthSessionKey, id);
			window.location.assign(body.authorizationUrl);
		} catch {
			oauthError = 'Could not start OAuth sign-in.';
		} finally {
			signingIn = false;
		}
	}

	/** Complete the callback from Settings so the request uses the original session. */
	async function completeSignIn() {
		const fragment = new URLSearchParams(location.hash.slice(1));
		if (!fragment.has('gatewayOAuth')) return;
		history.replaceState(history.state, '', location.pathname + location.search);
		signingIn = true;
		try {
			const id = sessionStorage.getItem(oauthSessionKey);
			sessionStorage.removeItem(oauthSessionKey);
			if (!id || fragment.get('gatewayOAuth') !== '1') throw new Error();
			const response = await fetch(resolve('/api/settings/mcp-gateway/oauth'), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					action: 'finish',
					id,
					state: fragment.get('state'),
					code: fragment.get('code')
				})
			});
			if (!response.ok) {
				oauthError = (await response.json()).message;
				return;
			}
			notice = `${id} signed in. Test the connection before approving tools.`;
		} catch {
			oauthError = 'OAuth sign-in did not complete. Start it again from this connection.';
		} finally {
			signingIn = false;
		}
	}

	/** Start a policy draft without changing the deployed settings. */
	function edit(row: GatewayConnection) {
		draft = { ...row, allowed: [...row.allowed], audiences: [...row.audiences] };
		notice = '';
		saveError = '';
		reviewing = false;
	}
	/** Apply only the current draft, with an explicit review for remote additions. */
	async function apply(confirmRemote = false) {
		if (!draft || saving) return;
		if (!confirmRemote && remoteAdditions.length) {
			reviewing = true;
			return;
		}
		saving = true;
		saveError = '';
		try {
			const response = await fetch(resolve('/api/settings/mcp-gateway'), {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					id: draft.id,
					enabled: draft.enabled,
					audiences: draft.audiences,
					allowed: draft.allowed,
					revision,
					confirmRemote
				})
			});
			const body = await response.json();
			if (!response.ok) {
				saveError = body.message || 'Gateway policy could not be saved.';
				if (
					response.status === 422 &&
					body.message === 'Review and confirm the remote tool exposure.'
				)
					reviewing = true;
				return;
			}
			receive(body);
			draft = null;
			reviewing = false;
			notice = 'Gateway policy saved and applied. Clients may need to refresh their tool list.';
		} catch {
			saveError = 'Gateway policy could not be saved.';
		} finally {
			saving = false;
		}
	}
</script>

<div class="gateway">
	<div class="heading">
		<strong>Upstream connections</strong>
		<div class="actions">
			{#if editable}<button
					type="button"
					onclick={beginAdd}
					disabled={loading || !!checking || !!draft || adding}>Add connection</button
				>{/if}
			<button type="button" onclick={reload} disabled={loading || !!checking || !!draft || adding}
				>Reload list</button
			>
		</div>
	</div>
	<p>
		DevHarbour serves approved tools on its existing <code>/mcp</code> endpoint. Add a connection and
		edit tool access without restarting. Tokens stay in private files on the host.
	</p>
	{#if adding}
		<form
			onsubmit={(event) => {
				event.preventDefault();
				void saveConnection();
			}}
		>
			<fieldset disabled={saving}>
				<legend>{editing ? 'Edit connection' : 'Add connection'}</legend>
				<div class="connection-fields">
					<label
						>Connection ID <input
							required
							maxlength="32"
							pattern="[a-z0-9]+(\x2d[a-z0-9]+)*"
							placeholder="jenkins"
							readonly={editing}
							bind:value={connectionId}
						/></label
					>
					<label
						>MCP server URL <input
							type="url"
							required
							maxlength="2048"
							placeholder="https://jenkins.example.org/mcp-server/mcp"
							bind:value={connectionUrl}
						/></label
					>
					<label
						>Authentication <select bind:value={auth}>
							<option value="none">None</option>
							<option value="basic">Basic (username and API token)</option>
							<option value="bearer">Bearer token</option>
							<option value="oauth">OAuth</option>
						</select></label
					>
					{#if auth === 'basic'}<label
							>Username <input required maxlength="128" bind:value={username} /></label
						>{/if}
					{#if auth === 'basic' || auth === 'bearer'}
						<label
							>{auth === 'bearer' ? 'Bearer token' : 'Password or API token'}
							<input
								type="password"
								autocomplete="new-password"
								required={!editing}
								maxlength="4096"
								bind:value={credential}
							/>
						</label>
					{/if}
					{#if auth === 'oauth'}
						<label
							>OAuth issuer URL <input
								type="url"
								required
								maxlength="2048"
								bind:value={issuer}
							/></label
						>
						<label>Public client ID <input required maxlength="256" bind:value={clientId} /></label>
						<label
							>Scopes (optional, space-separated) <input
								maxlength="1024"
								bind:value={scope}
							/></label
						>
						<p>
							Register the callback <code
								>{typeof window !== 'undefined'
									? window.location.origin
									: ''}/api/settings/mcp-gateway/oauth/callback</code
							> with the provider. Use a public client with PKCE (S256).
						</p>
					{/if}
				</div>
				{#if editing}
					<p>
						Saving changes disables this connection. Changing the URL, authentication type, or
						account also clears tool approvals.
					</p>
					{#if auth === 'basic' || auth === 'bearer'}<p>
							Enter a new credential to rotate it or change the connection details. The stored value
							is never displayed.
						</p>{/if}
					{#if auth === 'oauth'}<p>Sign in again after saving changes to the connection.</p>{/if}
				{:else}<p>
						Transport: Streamable HTTP. The connection starts disabled with no tools exposed.
					</p>{/if}
				{#if auth !== 'none'}<p>
						Use HTTPS for the server URL. DevHarbour stores this credential privately and never
						displays it again.
					</p>{/if}
				<div class="actions">
					<button
						type="button"
						onclick={() => {
							adding = false;
							credential = '';
							saveError = '';
						}}>Cancel</button
					>
					<button type="submit">{saving ? 'Saving…' : 'Save connection'}</button>
				</div>
				{#if saveError}<p role="alert">{saveError}</p>{/if}
			</fieldset>
		</form>
	{/if}

	{#if saveError && !adding && !draft}<p role="alert">{saveError}</p>{/if}
	{#if oauthError}<p role="alert">{oauthError}</p>{/if}
	{#if notice}<p role="status">{notice}</p>{/if}
	{#if loading}<p role="status">Loading connections…</p>
	{:else if failure}<p role="alert">Could not read the gateway configuration.</p>
	{:else if rows.length === 0}<p>No upstream connections configured.</p>
	{:else}
		{#each rows as row (row.id)}
			{@const result = Object.hasOwn(results, row.id) ? results[row.id] : undefined}
			<section>
				<div class="heading">
					<strong><code>{row.id}</code></strong>
					<div class="actions">
						<button
							type="button"
							onclick={() => probe(row.id)}
							disabled={!!checking || saving || reviewing || adding}
							>{checking === row.id ? 'Testing…' : 'Test connection'}</button
						>
						{#if row.usesOAuth && editable}
							<button
								type="button"
								disabled={row.enabled || signingIn || !!draft || adding || !!checking}
								onclick={() => signIn(row.id)}>Sign in to OAuth</button
							>
						{/if}
						{#if editable}<button
								type="button"
								disabled={saving || !!draft || adding || signingIn || !!checking}
								onclick={() => editConnection(row.id)}>Edit connection</button
							>{/if}
						{#if editable}<button
								type="button"
								onclick={() => edit(row)}
								disabled={!!draft || adding}>Edit policy</button
							>{/if}
					</div>
				</div>
				<p>
					{row.enabled ? 'Enabled' : 'Disabled'} · {row.audiences
						.map((audience) => (audience === 'local' ? 'Local AI' : 'Remote MCP'))
						.join(', ') || 'No listeners approved'}
				</p>
				<p>Allowlist: <code>{row.allowed.join(', ') || 'No tools approved'}</code></p>
				{#if draft?.id === row.id}
					<fieldset disabled={saving || reviewing}>
						<legend>Connection policy</legend>
						<label><input type="checkbox" bind:checked={draft.enabled} /> Enable connection</label>
						<div class="actions">
							<label
								><input type="checkbox" value="local" bind:group={draft.audiences} /> Local AI</label
							>
							<label
								><input type="checkbox" value="remote" bind:group={draft.audiences} /> Remote MCP</label
							>
						</div>
					</fieldset>
					<fieldset disabled={saving || reviewing}>
						<legend>Allowed tools</legend>
						{#if !result || result === 'error'}<p>
								Test connection to discover tools. You can remove existing approvals without
								testing.
							</p>{/if}
						{#each [...new Set( [...row.allowed, ...(result && result !== 'error' ? result.tools : []), ...draft.allowed] )].sort() as tool (tool)}
							<label class="tool"
								><input type="checkbox" value={tool} bind:group={draft.allowed} /><code
									>{row.id}__{tool}</code
								></label
							>
						{/each}
					</fieldset>
					{#if reviewing}
						<div class="review" aria-label="Review remote exposure">
							<strong>Review remote exposure</strong>
							<p>Every client with the shared Remote MCP token can call approved tools.</p>
							<p>
								<code
									>{(remoteAdditions.length ? remoteAdditions : draft.allowed)
										.map((tool) => `${row.id}__${tool}`)
										.join(', ')}</code
								>
							</p>
							<button
								type="button"
								disabled={saving}
								onclick={() => {
									reviewing = false;
									saveError = '';
								}}>Back</button
							>
							<button type="button" disabled={saving} onclick={() => apply(true)}
								>Confirm and apply</button
							>
						</div>
					{:else}
						<div class="actions">
							<button
								type="button"
								disabled={saving}
								onclick={() => {
									draft = null;
									saveError = '';
								}}>Discard</button
							>
							<button type="button" disabled={saving || !!checking} onclick={() => apply()}
								>{saving ? 'Applying…' : 'Apply policy'}</button
							>
						</div>
					{/if}
					{#if saveError}<p role="alert">{saveError}</p>{/if}
				{/if}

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
	.connection-fields {
		display: grid;
		gap: 0.7rem;
		margin-bottom: 0.75rem;
	}
	.connection-fields label {
		display: grid;
		gap: 0.3rem;
	}
	.connection-fields input,
	select,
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
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	fieldset,
	.review {
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
		margin: 0.75rem 0;
		padding: 0.75rem;
	}
	legend {
		padding: 0 0.3rem;
		font-weight: 600;
	}
	.tool {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
</style>

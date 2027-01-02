<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { Ellipsis, Pencil, RefreshCw, Search, Trash2, X } from 'lucide-svelte';
	import { resolve } from '$app/paths';
	import {
		accessChanged,
		addedRemoteTools,
		matchTools,
		setTools,
		toolCatalog,
		toolChanges,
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
	let picker = $state<HTMLDialogElement>();
	let removeDialog = $state<HTMLDialogElement>();
	let removing = $state<GatewayConnection | null>(null);
	let removeBusy = $state(false);
	let removeError = $state('');
	let menuFor = $state('');
	let query = $state('');
	let selectedOnly = $state(false);
	let pinned = $state<string[]>([]);
	let saved = $derived(draft ? rows.find((row) => row.id === draft?.id) : undefined);
	let probeResult = $derived(
		draft && Object.hasOwn(results, draft.id) ? results[draft.id] : undefined
	);
	let discovered = $derived(probeResult && probeResult !== 'error' ? probeResult.tools : undefined);
	let probeFailed = $derived(probeResult === 'error');
	let catalog = $derived(draft ? toolCatalog(saved?.allowed ?? [], discovered, draft.allowed) : []);
	let visible = $derived(
		matchTools(catalog, query).filter((tool) => !selectedOnly || pinned.includes(tool))
	);
	let filtered = $derived(query.trim() !== '' || selectedOnly);
	let selectable = $derived(visible.some((tool) => !draft?.allowed.includes(tool)));
	let clearable = $derived(visible.some((tool) => draft?.allowed.includes(tool)));
	let changes = $derived(toolChanges(saved?.allowed ?? [], draft?.allowed ?? []));
	let pending = $derived.by(() => {
		if (!draft || !saved) return '';
		const parts: string[] = [];
		if (changes.added.length) parts.push(`${changes.added.length} added`);
		if (changes.removed.length) parts.push(`${changes.removed.length} removed`);
		if (accessChanged(saved, draft)) parts.push('access changed');
		return parts.join(', ');
	});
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

	/** Open the tool sheet with a draft copy; discover tools when this page has not yet. */
	function openTools(row: GatewayConnection) {
		menuFor = '';
		draft = { ...row, allowed: [...row.allowed], audiences: [...row.audiences] };
		query = '';
		selectedOnly = false;
		notice = '';
		saveError = '';
		reviewing = false;
		picker?.showModal();
		if (!Object.hasOwn(results, row.id) && !checking) void probe(row.id);
	}

	/** Show only the tools selected now; the list stays stable while boxes are cleared. */
	function toggleSelectedOnly(on: boolean) {
		selectedOnly = on;
		pinned = on && draft ? [...draft.allowed] : [];
	}

	/** Select or clear every tool that the current filter shows. */
	function bulk(select: boolean) {
		if (draft) draft.allowed = setTools(draft.allowed, visible, select);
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
			const id = draft.id;
			saving = false;
			picker?.close();
			notice = `${id} updated. Clients may need to refresh their tool list.`;
		} catch {
			saveError = 'Gateway policy could not be saved.';
		} finally {
			saving = false;
		}
	}

	/** Ask before removing a connection; the dialog names what stops working. */
	function askRemove(row: GatewayConnection) {
		menuFor = '';
		removing = row;
		removeError = '';
		removeDialog?.showModal();
	}

	/** Remove the connection, its published tools and its stored secret in one request. */
	async function remove() {
		if (!removing || removeBusy) return;
		const id = removing.id;
		removeBusy = true;
		removeError = '';
		try {
			const response = await fetch(resolve('/api/settings/mcp-gateway'), {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'remove', id, revision })
			});
			const body = await response.json();
			if (!response.ok) {
				removeError = body.message || 'Connection could not be removed.';
				return;
			}
			receive(body);
			results = Object.fromEntries(Object.entries(results).filter(([key]) => key !== id));
			notice = `${id} removed. Its tools are no longer exposed.`;
			removeBusy = false;
			removeDialog?.close();
		} catch {
			removeError = 'Connection could not be removed.';
		} finally {
			removeBusy = false;
		}
	}

	/** Open or close one overflow menu and move focus into it. */
	async function toggleMenu(id: string) {
		menuFor = menuFor === id ? '' : id;
		if (!menuFor) return;
		await tick();
		menuItems(id)[0]?.focus();
	}

	/** The enabled items of one overflow menu, in display order. */
	function menuItems(id: string) {
		return [
			...document.querySelectorAll<HTMLElement>(
				`[data-menu="${CSS.escape(id)}"] [role="menuitem"]:enabled`
			)
		];
	}

	/** Move between menu items with the arrow keys; Escape returns focus to the trigger. */
	function menuKeys(event: KeyboardEvent, id: string) {
		const items = menuItems(id);
		const index = items.indexOf(document.activeElement as HTMLElement);
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const step = event.key === 'ArrowDown' ? 1 : -1;
			items[(index + step + items.length) % items.length]?.focus();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			menuFor = '';
			document.querySelector<HTMLElement>(`[data-menu="${CSS.escape(id)}"] > button`)?.focus();
		}
	}

	/** Show a menu in the top layer beside its trigger, so no panel or dock can cover it. */
	function placeMenu(menu: HTMLElement) {
		const trigger = menu.previousElementSibling;
		menu.showPopover();
		const place = () => {
			if (!(trigger instanceof HTMLElement)) return;
			const anchor = trigger.getBoundingClientRect();
			const { offsetWidth: width, offsetHeight: height } = menu;
			const left = Math.min(Math.max(8, anchor.right - width), innerWidth - width - 8);
			// Open upwards when the menu would run off the bottom of the viewport.
			const below = anchor.bottom + 4;
			const top = below + height > innerHeight - 8 ? Math.max(8, anchor.top - height - 4) : below;
			menu.style.left = `${left}px`;
			menu.style.top = `${top}px`;
		};
		place();
		window.addEventListener('resize', place);
		window.addEventListener('scroll', place, true);
		return () => {
			window.removeEventListener('resize', place);
			window.removeEventListener('scroll', place, true);
		};
	}

	/** Close the open menu on a press anywhere outside it. */
	function closeMenu(event: PointerEvent) {
		if (!menuFor) return;
		const inside =
			event.target instanceof Element &&
			event.target.closest(`[data-menu="${CSS.escape(menuFor)}"]`);
		if (!inside) menuFor = '';
	}

	/** Describe what the saved policy approves, in words that fit one line. */
	function summary(row: GatewayConnection) {
		const listeners = row.audiences
			.map((audience) => (audience === 'local' ? 'Local AI' : 'Remote MCP'))
			.join(' and ');
		const tools = row.allowed.length === 1 ? '1 tool' : `${row.allowed.length} tools`;
		return `${tools} approved · ${listeners || 'no listener'}`;
	}

	/** Whether the saved policy publishes at least one tool. */
	function live(row: GatewayConnection) {
		return row.enabled && row.audiences.length > 0 && row.allowed.length > 0;
	}

	/** Pluralize a count of tools or matches for button labels. */
	function count(value: number, one: string, many: string) {
		return `${value} ${value === 1 ? one : many}`;
	}
</script>

<svelte:window onpointerdown={closeMenu} />

<div class="gateway">
	<div class="heading">
		<strong>Upstream connections</strong>
		<div class="actions">
			{#if editable}<button
					type="button"
					class="primary"
					onclick={beginAdd}
					disabled={loading || !!checking || adding}>Add connection</button
				>{/if}
			<button type="button" onclick={reload} disabled={loading || !!checking || adding}
				>Reload list</button
			>
		</div>
	</div>
	<p>
		DevHarbour serves approved tools on its existing <code>/mcp</code> endpoint. Add a connection and
		choose its tools without restarting. Tokens stay in private files on the host.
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
					<button type="submit" class="primary">{saving ? 'Saving…' : 'Save connection'}</button>
				</div>
				{#if saveError}<p role="alert">{saveError}</p>{/if}
			</fieldset>
		</form>
	{/if}

	{#if saveError && !adding && !draft}<p role="alert">{saveError}</p>{/if}
	{#if oauthError}<p role="alert">{oauthError}</p>{/if}
	{#if notice}<p role="status" class="notice">{notice}</p>{/if}
	{#if loading}<p role="status">Loading connections…</p>
	{:else if failure}<p role="alert">Could not read the gateway configuration.</p>
	{:else if rows.length === 0}<p class="empty">No upstream connections configured.</p>
	{:else}
		<ul class="connections" aria-label="Upstream connections">
			{#each rows as row (row.id)}
				{@const result = Object.hasOwn(results, row.id) ? results[row.id] : undefined}
				<li class="connection">
					<div class="identity">
						<span class={['state', { on: live(row) }]} aria-hidden="true"></span>
						<div>
							<h3><code>{row.id}</code></h3>
							<p class="meta">
								<span class={['pill', { on: row.enabled }]}
									>{row.enabled ? 'Enabled' : 'Disabled'}</span
								>
								{summary(row)}
							</p>
						</div>
					</div>
					<div class="row-actions">
						{#if row.usesOAuth && editable}
							<button
								type="button"
								disabled={row.enabled || signingIn || adding || !!checking}
								onclick={() => signIn(row.id)}>Sign in to OAuth</button
							>
						{/if}
						{#if editable}<button
								type="button"
								class="primary"
								aria-label={`Manage tools for ${row.id}`}
								onclick={() => openTools(row)}
								disabled={adding}>Manage tools</button
							>{/if}
						<div class="menu" data-menu={row.id}>
							<button
								type="button"
								class="icon"
								aria-label={`More actions for ${row.id}`}
								aria-haspopup="menu"
								aria-expanded={menuFor === row.id}
								onclick={() => toggleMenu(row.id)}><Ellipsis size={16} /></button
							>
							{#if menuFor === row.id}
								<div
									role="menu"
									popover="manual"
									tabindex="-1"
									{@attach placeMenu}
									aria-label={`Actions for ${row.id}`}
									onkeydown={(event) => menuKeys(event, row.id)}
								>
									<button
										type="button"
										role="menuitem"
										disabled={!!checking}
										onclick={() => {
											menuFor = '';
											void probe(row.id);
										}}><RefreshCw size={14} /> Test connection</button
									>
									{#if editable}
										<button
											type="button"
											role="menuitem"
											disabled={saving || adding || signingIn || !!checking}
											onclick={() => {
												menuFor = '';
												void editConnection(row.id);
											}}><Pencil size={14} /> Edit connection</button
										>
										<button
											type="button"
											role="menuitem"
											class="danger"
											disabled={adding || !!checking}
											onclick={() => askRemove(row)}><Trash2 size={14} /> Remove connection</button
										>
									{/if}
								</div>
							{/if}
						</div>
					</div>
					{#if checking === row.id && draft?.id !== row.id}<p role="status" class="probe">
							Testing connection…
						</p>
					{:else if result === 'error'}<p role="alert" class="probe">
							Connection test failed. Check the host configuration, TLS, and upstream service.
						</p>
					{:else if result}<p role="status" class="probe ok">
							Connected · {count(result.tools.length, 'tool', 'tools')} discovered. Nothing was applied.
						</p>{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

<dialog
	bind:this={picker}
	class="sheet"
	aria-labelledby="gateway-tools-title"
	oncancel={(event) => {
		if (saving) event.preventDefault();
	}}
	onclose={() => {
		draft = null;
		reviewing = false;
		saveError = '';
	}}
>
	{#if draft}
		<header>
			<div>
				<h2 id="gateway-tools-title">Manage tools</h2>
				<p>Agents see <code>{draft.id}__<var>tool</var></code></p>
			</div>
			<button
				type="button"
				class="icon"
				aria-label="Close without saving"
				disabled={saving}
				onclick={() => picker?.close()}><X size={16} /></button
			>
		</header>
		<div class="sheet-body">
			{#if reviewing}
				<section class="review" aria-labelledby="gateway-review-title">
					<h3 id="gateway-review-title">Review remote exposure</h3>
					<p>
						Every client with the shared Remote MCP token can call these tools after you confirm.
					</p>
					<ul class="tool-list">
						{#each remoteAdditions.length ? remoteAdditions : draft.allowed as tool (tool)}
							<li><code>{draft.id}__{tool}</code></li>
						{/each}
					</ul>
				</section>
			{:else}
				<fieldset class="access" disabled={saving}>
					<legend>Access</legend>
					<label class="check"
						><input type="checkbox" role="switch" bind:checked={draft.enabled} /> Enable connection</label
					>
					<div class="listeners">
						<span>Listeners</span>
						<label class="check"
							><input type="checkbox" value="local" bind:group={draft.audiences} /> Local AI</label
						>
						<label class="check"
							><input type="checkbox" value="remote" bind:group={draft.audiences} /> Remote MCP</label
						>
					</div>
				</fieldset>
				<fieldset class="tools" disabled={saving}>
					<legend>Allowed tools</legend>
					<div class="toolbar">
						<div class="find">
							<label class="search"
								><Search size={14} /><input
									type="search"
									placeholder="Filter tools"
									aria-label="Filter tools"
									bind:value={query}
								/></label
							>
							<button type="button" disabled={!!checking} onclick={() => draft && probe(draft.id)}
								><span class={['spin', { active: checking === draft.id }]}
									><RefreshCw size={14} /></span
								>{discovered ? 'Refresh' : 'Discover tools'}</button
							>
						</div>
						<div class="bulk">
							<label class="check"
								><input
									type="checkbox"
									checked={selectedOnly}
									onchange={(event) => toggleSelectedOnly(event.currentTarget.checked)}
								/> Selected only</label
							>
							<span class="spacer"></span>
							<button type="button" class="link" disabled={!selectable} onclick={() => bulk(true)}
								>{filtered
									? `Select ${count(visible.length, 'match', 'matches')}`
									: `Select all ${visible.length}`}</button
							>
							<button type="button" class="link" disabled={!clearable} onclick={() => bulk(false)}
								>{filtered
									? `Clear ${count(visible.length, 'match', 'matches')}`
									: 'Clear selection'}</button
							>
						</div>
					</div>
					{#if checking === draft.id && !discovered}<p role="status" class="hint">
							Discovering tools…
						</p>
					{:else if probeFailed}<p role="alert" class="hint">
							Discovery failed. You can still clear approved tools. Check the connection, then
							select Discover tools again.
						</p>
					{:else if !discovered && catalog.length}<p class="hint">
							Showing approved tools. Discover tools to add more.
						</p>{/if}
					{#if catalog.length === 0}
						{#if discovered}<p class="empty">This server advertises no tools.</p>{/if}
					{:else}
						<ul class="tool-list" aria-label="Tools">
							{#each visible as tool (tool)}
								<li>
									<label title={`${draft.id}__${tool}`}
										><input type="checkbox" value={tool} bind:group={draft.allowed} /><code
											>{tool}</code
										>
										{#if changes.added.includes(tool)}<span class="tag added">Added</span>
										{:else if changes.removed.includes(tool)}<span class="tag removed">Removed</span
											>{/if}
										{#if discovered && !discovered.includes(tool)}<span class="tag stale"
												>Not advertised</span
											>{/if}</label
									>
								</li>
							{:else}
								<li class="none">
									{query.trim() ? `No tools match “${query.trim()}”.` : 'No tools are selected.'}
								</li>
							{/each}
						</ul>
					{/if}
				</fieldset>
			{/if}
		</div>
		<footer>
			{#if saveError}<p role="alert">{saveError}</p>{/if}
			<p class="count" aria-live="polite">
				<strong>{draft.allowed.length}</strong> of {catalog.length} selected{pending
					? ` · ${pending}`
					: ''}
			</p>
			<div class="actions">
				{#if reviewing}
					<button
						type="button"
						disabled={saving}
						onclick={() => {
							reviewing = false;
							saveError = '';
						}}>Back</button
					>
					<button type="button" class="primary" disabled={saving} onclick={() => apply(true)}
						>{saving ? 'Applying…' : 'Confirm and apply'}</button
					>
				{:else}
					<button type="button" disabled={saving} onclick={() => picker?.close()}>Cancel</button>
					<button
						type="button"
						class="primary"
						disabled={saving || !!checking || !pending}
						onclick={() => apply()}>{saving ? 'Applying…' : 'Apply changes'}</button
					>
				{/if}
			</div>
		</footer>
	{/if}
</dialog>

<dialog
	bind:this={removeDialog}
	class="confirm"
	aria-labelledby="gateway-remove-title"
	oncancel={(event) => {
		if (removeBusy) event.preventDefault();
	}}
	onclose={() => {
		removing = null;
		removeError = '';
	}}
>
	{#if removing}
		<h2 id="gateway-remove-title">Remove <code>{removing.id}</code>?</h2>
		<p>
			{live(removing)
				? `Agents lose its ${count(removing.allowed.length, 'approved tool', 'approved tools')} immediately.`
				: 'It exposes no tools now.'} DevHarbour deletes the connection and the credential or sign-in
			that Settings stored for it. Nothing changes on the upstream server.
		</p>
		{#if removeError}<p role="alert">{removeError}</p>{/if}
		<div class="actions">
			<button type="button" disabled={removeBusy} onclick={() => removeDialog?.close()}
				>Cancel</button
			>
			<button type="button" class="danger-button" disabled={removeBusy} onclick={remove}
				>{removeBusy ? 'Removing…' : 'Remove connection'}</button
			>
		</div>
	{/if}
</dialog>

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
	p {
		color: var(--settings-dim);
		margin: 0.35rem 0;
	}
	h2,
	h3 {
		margin: 0;
		font-size: 0.95rem;
		font-weight: 600;
	}
	code {
		overflow-wrap: anywhere;
	}
	var {
		font-style: italic;
	}
	.notice {
		color: #a3be8c;
	}
	.empty {
		padding: 1.5rem 0;
		text-align: center;
	}
	/* Connection list */
	.connections {
		list-style: none;
		margin: 0.75rem 0 0;
		padding: 0;
		display: grid;
		gap: 0.5rem;
	}
	.connection {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.625rem;
		padding: 0.7rem 0.8rem;
	}
	.identity {
		display: flex;
		align-items: flex-start;
		gap: 0.65rem;
		min-width: 0;
	}
	.identity p {
		margin: 0.2rem 0 0;
	}
	.state {
		flex: none;
		width: 0.55rem;
		height: 0.55rem;
		margin-top: 0.35rem;
		border-radius: 50%;
		background: var(--settings-edge);
	}
	.state.on {
		background: #a3be8c;
		box-shadow: 0 0 0 3px color-mix(in srgb, #a3be8c 25%, transparent);
	}
	.meta {
		font-size: 0.8rem;
	}
	.pill {
		display: inline-block;
		margin-right: 0.35rem;
		padding: 0 0.45rem;
		border: 1px solid var(--settings-edge);
		border-radius: 999px;
		font-size: 0.7rem;
		font-weight: 600;
	}
	.pill.on {
		border-color: color-mix(in srgb, #a3be8c 60%, transparent);
		color: #a3be8c;
	}
	.probe {
		flex-basis: 100%;
		margin: 0;
		font-size: 0.8rem;
	}
	.probe.ok {
		color: #a3be8c;
	}
	.row-actions,
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	/* Controls */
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
	button,
	.search {
		border: 1px solid var(--settings-edge);
		color: var(--s-button-fg, inherit);
		background: var(--s-button-bg, transparent);
		padding: 0.35rem 0.75rem;
		border-radius: 0.5rem;
	}
	button {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		font-weight: var(--s-button-weight, 600);
		cursor: pointer;
		transition:
			background 120ms,
			transform 80ms;
	}
	button:hover:enabled {
		background: var(--s-button-hover, var(--settings-edge));
	}
	button:active:enabled {
		transform: scale(0.97);
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	button:focus-visible,
	.search:focus-within {
		outline: 2px solid var(--settings-accent);
		outline-offset: 2px;
	}
	.primary {
		border-color: var(--settings-accent);
		background: var(--settings-accent);
		color: var(--settings-on-accent);
	}
	.primary:hover:enabled {
		background: color-mix(in srgb, var(--settings-accent) 85%, #eceff4);
	}
	.icon {
		padding: 0.35rem;
	}
	.link {
		border-color: transparent;
		background: transparent;
		padding: 0.2rem 0.4rem;
	}
	.check {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
	}
	input[type='checkbox'] {
		width: 1rem;
		height: 1rem;
		accent-color: var(--settings-accent);
	}
	fieldset {
		/* A fieldset keeps its content width by default; let it shrink to a phone screen. */
		min-inline-size: 0;
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
		margin: 0.75rem 0;
		padding: 0.75rem;
	}
	legend {
		padding: 0 0.3rem;
		font-weight: 600;
	}
	/* Overflow menu */
	.menu {
		position: relative;
	}
	[role='menu'] {
		position: fixed;
		inset: auto;
		margin: 0;
		color: inherit;
		display: grid;
		min-width: 12rem;
		padding: 0.3rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.625rem;
		background: var(--settings-surface);
		box-shadow:
			0 1px 2px rgb(46 52 64 / 0.35),
			0 10px 28px rgb(46 52 64 / 0.3);
	}
	[role='menuitem'] {
		justify-content: flex-start;
		border-color: transparent;
		background: transparent;
		color: inherit;
		border-radius: 0.35rem;
		font-weight: 500;
	}
	.danger {
		color: #bf616a;
	}
	.danger-button {
		border-color: #bf616a;
		background: #bf616a;
		color: #eceff4;
	}
	.danger-button:hover:enabled {
		background: color-mix(in srgb, #bf616a 85%, #2e3440);
	}
	/* Dialogs */
	dialog {
		color: inherit;
		background: var(--settings-surface);
		border: 1px solid var(--settings-edge);
		padding: 0;
		box-shadow:
			0 1px 3px rgb(46 52 64 / 0.4),
			0 24px 60px rgb(46 52 64 / 0.45);
	}
	dialog::backdrop {
		background: rgb(46 52 64 / 0.55);
	}
	.sheet {
		margin: 0 0 0 auto;
		width: min(34rem, 100vw);
		max-width: 100vw;
		height: 100dvh;
		max-height: 100dvh;
		border-width: 0 0 0 1px;
		border-radius: 0;
	}
	.sheet[open] {
		display: flex;
		flex-direction: column;
		animation: slide-in 220ms cubic-bezier(0.2, 0.9, 0.3, 1.05);
	}
	.sheet header,
	.sheet footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
		padding: 0.9rem 1.1rem;
	}
	.sheet header {
		border-bottom: 1px solid var(--settings-edge);
	}
	.sheet header p {
		margin: 0.15rem 0 0;
		font-size: 0.8rem;
	}
	.sheet footer {
		border-top: 1px solid var(--settings-edge);
		background: var(--settings-surface);
	}
	.sheet footer [role='alert'] {
		flex-basis: 100%;
		margin: 0;
		color: #bf616a;
	}
	.count {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}
	.sheet-body {
		flex: 1;
		overflow: auto;
		padding: 0 1.1rem;
		overscroll-behavior: contain;
	}
	.access {
		display: grid;
		gap: 0.6rem;
	}
	.listeners {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
	}
	.listeners > span {
		color: var(--settings-dim);
		font-size: 0.8rem;
	}
	.tools {
		padding-top: 0;
	}
	.toolbar {
		position: sticky;
		top: 0;
		z-index: 1;
		display: grid;
		gap: 0.4rem;
		margin: 0 -0.75rem;
		padding: 0.6rem 0.75rem 0.4rem;
		background: var(--settings-surface);
		border-bottom: 1px solid var(--settings-edge);
	}
	.find {
		display: flex;
		gap: 0.5rem;
	}
	.search {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
		cursor: text;
	}
	.search input {
		flex: 1;
		min-width: 0;
		border: 0;
		background: transparent;
		color: inherit;
		outline: none;
	}
	.bulk {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.5rem;
		font-size: 0.8rem;
	}
	.spacer {
		flex: 1;
	}
	.hint {
		font-size: 0.8rem;
	}
	.tool-list {
		list-style: none;
		margin: 0.25rem 0 0;
		padding: 0;
	}
	.tool-list li + li {
		border-top: 1px solid color-mix(in srgb, var(--settings-edge) 55%, transparent);
	}
	.tool-list label,
	.review .tool-list li {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.45rem 0.25rem;
		border-radius: 0.35rem;
		cursor: pointer;
	}
	.tool-list label:hover {
		background: color-mix(in srgb, var(--settings-edge) 35%, transparent);
	}
	.tool-list code {
		flex: 1;
	}
	.tool-list .none {
		padding: 1rem 0.25rem;
		color: var(--settings-dim);
	}
	.tag {
		flex: none;
		padding: 0 0.4rem;
		border-radius: 999px;
		font-size: 0.7rem;
		font-weight: 600;
	}
	.added {
		background: color-mix(in srgb, #a3be8c 22%, transparent);
		color: #a3be8c;
	}
	.removed {
		background: color-mix(in srgb, #bf616a 22%, transparent);
		color: #bf616a;
	}
	.stale {
		background: color-mix(in srgb, var(--settings-warn) 22%, transparent);
		color: var(--settings-warn);
	}
	.review {
		margin: 1rem 0;
		padding: 0.9rem;
		border: 1px solid color-mix(in srgb, var(--settings-warn) 60%, transparent);
		border-radius: 0.5rem;
	}
	.spin {
		display: inline-flex;
	}
	.spin.active {
		animation: spin 900ms linear infinite;
	}
	.confirm {
		/* The global reset removes the browser margin that centers a modal dialog. */
		margin: auto;
		width: min(28rem, calc(100vw - 2rem));
		padding: 1.1rem 1.2rem;
		border-radius: 0.75rem;
	}
	.confirm[open] {
		animation: rise 180ms cubic-bezier(0.2, 0.9, 0.3, 1.05);
	}
	.confirm .actions {
		justify-content: flex-end;
		margin-top: 1rem;
	}
	.confirm [role='alert'] {
		color: #bf616a;
	}
	@keyframes slide-in {
		from {
			transform: translateX(2.5rem);
			opacity: 0;
		}
	}
	@keyframes rise {
		from {
			transform: translateY(0.5rem) scale(0.98);
			opacity: 0;
		}
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.sheet[open],
		.confirm[open],
		.spin.active {
			animation: none;
		}
	}
	@media (max-width: 40rem) {
		.connection {
			align-items: flex-start;
		}
		.row-actions {
			width: 100%;
		}
		.row-actions .primary {
			flex: 1;
			justify-content: center;
		}
		.sheet {
			width: 100vw;
			border-width: 0;
		}
		.sheet footer .actions {
			width: 100%;
		}
		.sheet footer .actions button {
			flex: 1;
			justify-content: center;
		}
	}
</style>

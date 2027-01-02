<script lang="ts">
	/** Save only edits desired state; reviewed recreation runs in an independent worker. */
	import { getContext, untrack, onMount } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { ArrowLeft, Settings, Sun, Moon, RefreshCw } from 'lucide-svelte';
	import puffin from '$lib/assets/favicon.svg';
	import McpGatewaySettings from '$lib/settings/McpGatewaySettings.svelte';
	import SettingsBanner from '$lib/settings/SettingsBanner.svelte';
	import ApplyControl from '$lib/settings/ApplyControl.svelte';
	import SettingField from '$lib/settings/SettingField.svelte';
	import { withModeDefault } from '$lib/settings/modeDefaults';
	import ApplyPill from '$lib/settings/ApplyPill.svelte';
	import GitRefMenu from '$lib/components/GitRefMenu.svelte';
	import { IMAGE_TAG_API, SOURCE_REF_API } from '$lib/gitRefs';
	import TailscaleGuide from '$lib/settings/TailscaleGuide.svelte';
	import EnvironmentEditor from '$lib/settings/EnvironmentEditor.svelte';
	import {
		APPLY_POLICIES,
		SECTIONS,
		applyPolicy,
		type ManagedConfig,
		type SettingValue,
		type SettingsResult,
		type SettingsSnapshot
	} from '$lib/settings/types';
	interface Props {
		/** The redacted settings that the server loaded for this page. */
		settings: SettingsResult;
		/** True in the main area of the desktop layout, which supplies header and theme. */
		embedded?: boolean;
	}
	let { settings, embedded = false }: Props = $props();
	let current = $state<SettingsResult>(untrack(() => settings));
	let draft = $state<ManagedConfig | null>(
		untrack(() => (settings.available ? structuredClone(settings.config) : null))
	);
	/** The registry repository of the published DevHarbour image. */
	const IMAGE_REPOSITORY = 'ghcr.io/axelthas/devharbour';
	/** The open menu of the Version section. Only one is open at a time. */
	let versionMenu = $state<'ref' | 'image' | null>(null);
	/** The menu text of the image setting: only the version for the DevHarbour image. */
	const imageVersion = $derived.by(() => {
		const image = String(draft?.settings.image ?? `${IMAGE_REPOSITORY}:latest`);
		return image.startsWith(`${IMAGE_REPOSITORY}:`)
			? image.slice(IMAGE_REPOSITORY.length + 1)
			: image;
	});
	/** Select the branch, tag or commit of a local build, then close the menu. */
	function selectSourceRef(ref: string) {
		if (draft?.source) draft.source.ref = ref;
		versionMenu = null;
	}
	/** Select a published version, or a typed full image reference, then close the menu. */
	function selectImage(value: string) {
		change('image', value.includes('/') ? value : `${IMAGE_REPOSITORY}:${value}`);
		versionMenu = null;
	}
	// A link can open one section, for example ?section=host.
	let section = $state(
		untrack(() => {
			const wanted = page.url.searchParams.get('section');
			return SECTIONS.some((item) => item.id === wanted) ? (wanted as string) : 'general';
		})
	);
	const layoutTheme = getContext<{ readonly dark: boolean } | undefined>('devharbour-theme');

	let dark = $state(true);
	let busy = $state(false);
	let error = $state('');
	let message = $state('');
	let password = $state('');
	let repeat = $state('');
	let environmentDirty = $state(false);
	let allowExposure = $state(false);
	let review = $state<HTMLDialogElement>();
	const snapshot = $derived(current.available ? current : null);
	const fields = $derived(Object.entries(snapshot?.schema.properties.settings.properties ?? {}));
	const changes = $derived.by(() => {
		if (!snapshot || !draft) return [];
		const before = snapshot.config;
		const edited = draft;
		const keys = new Set([...Object.keys(before.settings), ...Object.keys(draft.settings)]);
		const result = [...keys].filter(
			(key) => JSON.stringify(before.settings[key]) !== JSON.stringify(edited.settings[key])
		);
		if (before.restartPolicy !== draft.restartPolicy) result.push('restartPolicy');
		if (JSON.stringify(before.source) !== JSON.stringify(draft.source)) result.push('source');
		return result;
	});
	const dirty = $derived(changes.length > 0);
	const definitions = $derived(snapshot?.schema.properties.settings.properties ?? {});
	/** True when every changed setting applies at once. */
	const liveOnly = $derived(
		dirty && changes.every((key) => applyPolicy(key, definitions) === 'live')
	);
	const isDark = $derived(embedded && layoutTheme ? layoutTheme.dark : dark);
	const accessMode = $derived(
		draft?.settings['tailscale-socket']
			? 'tailscale'
			: ['127.0.0.1', '::1', 'localhost'].includes(
						String(draft?.settings['bind-address'] ?? '127.0.0.1')
				  )
				? 'local'
				: 'custom'
	);
	const mcpEnabled = $derived(
		Boolean(
			draft?.settings.brain ||
			draft?.settings['brain-port'] ||
			draft?.settings['brain-token-file'] ||
			draft?.settings['brain-funnel']
		)
	);
	const anyDirty = $derived(dirty || environmentDirty || !!password || !!repeat);
	const selected = $derived(SECTIONS.find((item) => item.id === section)!);
	/**
	 * Settings that widen access. The host refuses a save that changes one of them without
	 * explicit approval, so these changes always go through the review, also when they are live.
	 */
	const newExposure = $derived(
		changes.some((key) =>
			[
				'bind-address',
				'origin',
				'tailscale-socket',
				'brain-funnel',
				'brain-public-screenshots',
				'brain-public-recordings',
				'brain-autogrant',
				'tailscale-allow-wildcard-bindings'
			].includes(key)
		)
	);
	const autograntChange = $derived(changes.includes('brain-autogrant'));
	const json = $derived(draft ? JSON.stringify(draft, null, 2) : '');
	const savedLines = $derived(
		new Set(snapshot ? JSON.stringify(snapshot.config, null, 2).split('\n') : [])
	);

	onMount(() => {
		dark = localStorage.getItem('devcontainer-dashboard-theme') !== 'light';
	});
	beforeNavigate(({ cancel }) => {
		if (anyDirty && !window.confirm('Discard unsaved Settings changes?')) cancel();
	});

	/** Warn for reload/close without persisting sensitive draft input. */
	function leaving(event: BeforeUnloadEvent) {
		if (anyDirty) {
			event.preventDefault();
			event.returnValue = '';
		}
	}
	/** Confirm before unmounting section-local environment or credential drafts. */
	function selectSection(next: string) {
		if (next === section) return;
		if (
			(environmentDirty || password || repeat) &&
			!window.confirm('Discard unsaved environment/password input?')
		)
			return;
		environmentDirty = false;
		password = '';
		repeat = '';
		section = next;
	}
	/** Use the same theme preference as the desktop dashboard. */
	function theme() {
		dark = !dark;
		localStorage.setItem('devcontainer-dashboard-theme', dark ? 'dark' : 'light');
	}
	/** Edit one desired launcher setting; default values remain visibly distinct. */
	function change(name: string, value: SettingValue | undefined) {
		if (!draft) return;
		if (value === undefined) delete draft.settings[name];
		else draft.settings[name] = value;
		if (name === 'brain' && value === false)
			for (const key of [
				'brain-port',
				'brain-token-file',
				'brain-autogrant',
				'brain-funnel',
				'brain-funnel-port',
				'brain-public-screenshots',
				'brain-public-recordings'
			])
				delete draft.settings[key];
		if (name === 'brain-funnel' && value !== true) {
			delete draft.settings['brain-funnel-port'];
			delete draft.settings['brain-public-screenshots'];
			delete draft.settings['brain-public-recordings'];
		}
		message = '';
	}
	/** Hide controls that cannot affect the selected access or listener mode. */
	function visible(name: string): boolean {
		if (name === 'bind-address') return accessMode === 'custom';
		if (name === 'local-service-dock') return accessMode === 'local';
		if (name === 'local-allow-wildcard-bindings')
			return accessMode === 'local' && draft?.settings['local-service-dock'] !== false;
		if (name === 'origin') return accessMode !== 'local';
		if (name.startsWith('tailscale-')) return accessMode === 'tailscale';
		if (name.startsWith('gateway')) return accessMode === 'custom';
		// The Version section shows the image with a version menu, not as a text field.
		if (name === 'image') return false;
		if (name === 'gateway-host' || name === 'gateway-ports')
			return accessMode === 'custom' && Boolean(draft?.settings.gateway);
		if (name.startsWith('brain-'))
			return (
				mcpEnabled &&
				(!name.startsWith('brain-funnel') || accessMode === 'tailscale') &&
				(!['brain-funnel-port', 'brain-public-screenshots', 'brain-public-recordings'].includes(
					name
				) ||
					Boolean(draft?.settings['brain-funnel']))
			);
		return true;
	}
	/** Change access explicitly and clear settings that no longer apply. */
	function access(mode: string) {
		if (!draft) return;
		for (const name of [
			'gateway',
			'gateway-host',
			'gateway-ports',
			'tailscale-socket',
			'tailscale-ports',
			'tailscale-gateway-port',
			'tailscale-allow-wildcard-bindings',
			'local-service-dock',
			'local-allow-wildcard-bindings',
			'brain-funnel',
			'brain-funnel-port',
			'brain-public-screenshots',
			'brain-public-recordings',
			'origin'
		])
			delete draft.settings[name];
		change('bind-address', '127.0.0.1');
		if (mode === 'tailscale') change('tailscale-socket', '/var/run/tailscale/tailscaled.sock');
		if (mode === 'custom') change('bind-address', '0.0.0.0');
	}
	/** Return to saved desired state without modifying the host. */
	function discard() {
		if (snapshot) draft = structuredClone($state.snapshot(snapshot.config));
		error = '';
		message = '';
	}
	/** Send one bounded operation; failed saves preserve local input for correction. */
	async function save(operation: string, extra: Record<string, unknown>): Promise<void> {
		if (!snapshot) return;
		busy = true;
		error = '';
		message = '';
		try {
			const response = await fetch(resolve('/api/settings'), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...extra, operation, revision: snapshot.revision })
			});
			if (response.status === 401)
				throw new Error('Your login expired. Sign in again before saving.');
			const result = await response.json();
			if (!response.ok) throw new Error(result.message || 'Settings could not be saved.');
			current = result as SettingsSnapshot;
			draft = structuredClone(result.config);
			password = '';
			repeat = '';
			review?.close();
			message = result.liveError
				? `Saved, but not applied: ${result.liveError}`
				: operation === 'password'
					? 'The new password is active. Other browsers are signed out.'
					: result.liveApplied?.length && !result.pending
						? 'Applied. Nothing restarted.'
						: 'Saved. Recreate DevHarbour from the pending-changes banner to apply.';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Settings could not be saved.';
			throw cause;
		} finally {
			busy = false;
		}
	}
	/** Review the exact desired settings before writing anything. */
	function reviewSave(event?: SubmitEvent) {
		event?.preventDefault();
		allowExposure = false;
		review?.showModal();
	}
	/** Save reviewed desired JSON, without starting or replacing containers. */
	async function confirmSave() {
		try {
			await save('save', { config: draft, allowExposure });
		} catch {
			/* Keep review open. */
		}
	}
	/** Save changes that all apply at once. No review is needed: nothing restarts. */
	async function applyLive() {
		try {
			await save('save', { config: draft, allowExposure: false });
		} catch {
			/* Keep the draft for correction. */
		}
	}
	/** Replace the password through the dedicated write-only operation. */
	async function passwordSave() {
		try {
			await save('password', { password });
		} catch {
			/* Keep input for correction. */
		}
	}
	/** Reload fresh host state without silently discarding any draft. */
	async function reload(checkDraft = true) {
		if (
			checkDraft &&
			anyDirty &&
			!window.confirm('Discard draft changes and reload from the host?')
		)
			return;
		busy = true;
		try {
			const response = await fetch(resolve('/api/settings'), { cache: 'no-store' });
			if (!response.ok) throw new Error('Could not reload Settings. Check your login.');
			current = await response.json();
			draft = current.available ? structuredClone($state.snapshot(current.config)) : null;
			environmentDirty = false;
			password = '';
			repeat = '';
			error = '';
			message = '';
		} catch {
			error = 'Could not reload Settings. Check your login.';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:window onbeforeunload={leaving} />
<div
	class:light={!isDark}
	class:dark={isDark}
	class:has-draft={dirty}
	class:embedded
	class="settings-app"
>
	{#if !embedded}<header>
			<div class="header-inner">
				<img src={puffin} width="34" height="34" alt="" /><strong
					>Dev<span class="brand-accent">Harbour</span></strong
				><span class="dim">/ Settings</span>
				<div class="header-actions">
					<button
						type="button"
						onclick={() => void reload()}
						disabled={busy}
						aria-label="Reload Settings"><RefreshCw size={17} /></button
					><button type="button" onclick={theme} aria-label="Toggle theme"
						>{#if dark}<Sun size={17} />{:else}<Moon size={17} />{/if}</button
					><a href={resolve('/(desktop)')}><ArrowLeft size={16} /> Containers</a>
				</div>
			</div>
		</header>{/if}
	<SettingsBanner initial={snapshot} showSuccess />
	<div class="layout">
		<nav aria-label="Settings sections">
			{#each SECTIONS as item (item.id)}<button
					type="button"
					class:active={section === item.id}
					aria-current={section === item.id ? 'page' : undefined}
					onclick={() => selectSection(item.id)}
					>{item.title}{#if fields.some(([key, field]) => field['x-section'] === item.id && changes.includes(key)) || (item.id === 'general' && changes.includes('restartPolicy')) || (item.id === 'version' && changes.includes('source'))}<span
							class="dot"
						></span>{/if}</button
				>{/each}
		</nav>
		<main>
			<div class="heading">
				<h1>{selected.title}</h1>
				{#if embedded}<button
						type="button"
						class="reload"
						onclick={() => void reload()}
						disabled={busy}
						aria-label="Reload Settings from the host"
						title="Reload Settings from the host"><RefreshCw size={15} /></button
					>{/if}
			</div>
			<p class="lede">{selected.description}</p>
			{#if section !== 'file' && section !== 'mcp-gateway'}<dl class="legend">
					{#each Object.entries(APPLY_POLICIES) as [policy, item] (policy)}<div>
							<dt><ApplyPill {policy} /></dt>
							<dd>{item.effect}</dd>
						</div>{/each}
				</dl>{/if}
			<div aria-live="polite">
				{#if error}<p class="notice error">{error}</p>{/if}{#if message}<p class="notice success">
						{message}
					</p>{/if}
			</div>
			{#if !current.available}
				<div class="panel unavailable">
					<Settings size={32} />
					<h2>Managed Settings unavailable</h2>
					<p>{current.message}</p>
					<p>
						Settings are temporarily locked while applying. If no operation is active and the config
						mount is absent, install the current devharbour command on the host, then run <code
							>devharbour restart</code
						> to add the private config-directory mount.
					</p>
				</div>
			{:else if snapshot && draft}
				{#if section === 'mcp-gateway'}
					<McpGatewaySettings />
				{:else if section === 'env'}
					<fieldset disabled={busy || environmentDirty}>
						<legend class="sr-only">Environment file paths</legend>
						<div class="panel">
							{#each fields.filter(([, field]) => field['x-section'] === 'env') as [name, definition] (name)}
								<SettingField
									{name}
									definition={withModeDefault(name, definition, draft.settings)}
									value={draft.settings[name]}
									changed={changes.includes(name)}
									onchange={(value) => change(name, value)}
								/>
							{/each}
						</div>
					</fieldset>
					{#if dirty}<p class="notice">
							Save or discard configuration edits before editing environment values.
						</p>{/if}
					{#key snapshot.revision}<EnvironmentEditor
							{snapshot}
							disabled={dirty}
							{busy}
							onsave={save}
							ondirty={(value) => (environmentDirty = value)}
						/>{/key}
				{:else if section === 'file'}
					<div class="panel file-info">
						<p><strong>Host path</strong><code>{snapshot.path}</code></p>
						<p><strong>Instance</strong><code>{draft.instanceName}</code></p>
						<p>
							<strong>File protection</strong><span
								>Directory 0700, files 0600. CLI and UI use the same lock.</span
							>
						</p>
						<p>
							<strong>Last applied</strong><span
								>{snapshot.appliedAt
									? new Date(snapshot.appliedAt * 1000).toLocaleString()
									: 'Not recorded'}</span
							>
						</p>
						<p>
							<strong>Login password</strong><span
								>Write-only, referenced by config.json. No password values are returned.</span
							>
						</p>
					</div>
					<div class="mirror" id="settings-json-preview">
						<div class="mirror-heading">
							<span>config.json</span><small>{dirty ? 'Draft' : 'Saved desired state'}</small>
						</div>
						<pre
							aria-label="Configuration preview">{#each json.split('\n') as line, index (index)}<div
									class:line-changed={!savedLines.has(line)}><span class="line-number"
										>{index + 1}</span
									>{line}</div>{/each}</pre>
						<div class="mirror-footer">No secret values · {changes.length} unsaved settings</div>
					</div>
					<details class="panel commands">
						<summary>Host commands</summary>
						<pre>devharbour start
devharbour stop
devharbour restart
devharbour status
devharbour logs
devharbour open
devharbour use &lt;version&gt;
devharbour use --branch &lt;ref&gt;
devharbour reset-password</pre>
						<p>
							The command controls DevHarbour and selects its version. It has no setting options:
							change settings here or in the file. Restart applies saved settings and replaces the
							container only when a Recreate setting changed.
						</p>
					</details>
				{:else}
					<form onsubmit={reviewSave} id="settings-form">
						<fieldset disabled={busy || environmentDirty}>
							<legend class="sr-only">{selected.title} settings</legend>
							<div class="panel fields">
								{#if section === 'access'}
									<div class="special">
										<label for="access-mode">Access mode <ApplyPill policy="recreate" /></label>
										<select
											id="access-mode"
											value={accessMode}
											onchange={(event) => access(event.currentTarget.value)}
											><option value="local">This machine only (recommended)</option><option
												value="tailscale">Tailscale HTTPS</option
											><option value="custom">Custom network binding</option></select
										>
										<small
											>This machine only: only a browser on this computer can open DevHarbour.
											Tailscale HTTPS: your own devices reach DevHarbour through your tailnet.
											Custom network binding: every computer that can reach this host sees the login
											page.</small
										>
									</div>
								{/if}

								{#if section === 'general'}
									<div class="special">
										<label for="restart-policy"
											>Start with the host <ApplyPill policy="live" /></label
										><select id="restart-policy" bind:value={draft.restartPolicy}
											>{#each ['always', 'unless-stopped', 'on-failure', 'no'] as policy (policy)}<option
													value={policy}>{policy}</option
												>{/each}</select
										><small
											>Whether Docker starts DevHarbour again after a reboot or a crash. always is
											the usual choice for a computer that you leave running. Default: always.</small
										>
									</div>
								{/if}
								{#if section === 'tailscale'}
									<TailscaleGuide
										selected={accessMode === 'tailscale'}
										onEnable={(origin) => {
											access('tailscale');
											change('origin', origin);
										}}
									/>
								{/if}
								{#if section === 'version'}
									<div class="special">
										<label for="source-mode"
											>Run DevHarbour from <ApplyPill policy="recreate" /></label
										><select
											id="source-mode"
											value={draft.source?.mode ?? 'published'}
											onchange={(event) => {
												if (draft)
													draft.source = {
														...draft.source,
														mode: event.currentTarget.value,
														...(event.currentTarget.value === 'build'
															? { ref: draft.source?.ref ?? 'main' }
															: {})
													};
											}}
											><option value="published">Published image</option><option value="build"
												>Build locally on the host</option
											></select
										><small
											>A published image is a tested release from the registry. A local build
											compiles DevHarbour on this host from a branch or tag of its repository. The
											current DevHarbour keeps running during the build.</small
										>
									</div>
									{#if draft.source?.mode === 'build'}<div class="special">
											<label for="source-ref">Branch or tag <ApplyPill policy="recreate" /></label>
											<GitRefMenu
												id="source-ref"
												api={SOURCE_REF_API}
												currentBranch={(draft.source.ref ?? 'main').replace(/^refs\/heads\//, '')}
												currentTag={(draft.source.ref ?? 'main').replace(/^refs\/tags\//, '')}
												open={versionMenu === 'ref'}
												checkingOut={false}
												onToggle={() => (versionMenu = versionMenu === 'ref' ? null : 'ref')}
												onClose={() => (versionMenu = null)}
												onCheckout={(target) =>
													selectSourceRef(
														'branch' in target
															? `refs/heads/${target.branch}`
															: 'tag' in target
																? `refs/tags/${target.tag}`
																: target.remote
													)}
												onCustom={selectSourceRef}
												labels={{
													local: 'Branches',
													search: 'Search branches and tags, or type a commit',
													fetch: 'Read the branches and tags of the DevHarbour repository again'
												}}
											/>
											<small
												>The branch or tag of the DevHarbour repository to build. The devharbour
												command resolves it to a commit when it builds.</small
											>
											{#if snapshot?.config.source?.mode === 'build' && snapshot.config.source.revision}
												<small
													>Saved commit: <code>{snapshot.config.source.revision.slice(0, 12)}</code
													></small
												>
												<ApplyControl
													{snapshot}
													branchTip
													label="Update to branch tip"
													disabled={busy || changes.length > 0 || snapshot.pending}
												/>
											{/if}
										</div>{:else}<div class="special">
											<label for="image-version">Version <ApplyPill policy="recreate" /></label>
											<GitRefMenu
												id="image-version"
												api={IMAGE_TAG_API}
												currentTag={imageVersion}
												open={versionMenu === 'image'}
												checkingOut={false}
												onToggle={() => (versionMenu = versionMenu === 'image' ? null : 'image')}
												onClose={() => (versionMenu = null)}
												onCheckout={(target) => 'tag' in target && selectImage(target.tag)}
												onCustom={selectImage}
												labels={{
													tags: 'Published versions',
													search: 'Search versions, or type an image reference',
													none: 'No version matches',
													fetch: 'Read the published versions from the registry again'
												}}
											/>
											<small
												>The published version of the DevHarbour image. <code>latest</code> is the newest
												release. To use an image of another registry, type its full reference.</small
											>
										</div>{/if}
								{/if}
								{#each fields.filter(([, field]) => field['x-section'] === section && field['x-web-editable'] !== false) as [name, definition] (name)}
									{#if visible(name)}
										<SettingField
											{name}
											definition={withModeDefault(name, definition, draft.settings)}
											value={draft.settings[name]}
											changed={changes.includes(name)}
											onchange={(value) => change(name, value)}
										/>
									{/if}
								{/each}
							</div>
						</fieldset>
					</form>
					{#if section === 'access'}<div class="panel password">
							<h2>Login password <ApplyPill policy="live" /></h2>
							<p>
								The one password that opens DevHarbour. Everyone who has it has full access to this
								host. Save or discard other changes first.
							</p>
							<label for="password">New password</label><input
								id="password"
								type="password"
								autocomplete="new-password"
								bind:value={password}
								disabled={dirty || busy || environmentDirty}
							/><label for="repeat-password">Repeat password</label><input
								id="repeat-password"
								type="password"
								autocomplete="new-password"
								bind:value={repeat}
								disabled={dirty || busy || environmentDirty}
							/><button
								type="button"
								class="primary"
								onclick={passwordSave}
								disabled={dirty ||
									busy ||
									environmentDirty ||
									password.length < 12 ||
									password !== repeat}>Save new password</button
							><small
								>At least 12 characters. The new password is active at once, and other browsers are
								signed out. DevHarbour stores it in a private file, never in config.json.</small
							>
						</div>{/if}
				{/if}
			{/if}
		</main>
	</div>
	{#if dirty}<div class="dock">
			<strong>{changes.length} unsaved change{changes.length === 1 ? '' : 's'}</strong>
			<ApplyPill policy={liveOnly ? 'live' : 'recreate'} />
			<span>{APPLY_POLICIES[liveOnly ? 'live' : 'recreate'].effect}</span>
			<button type="button" onclick={discard} disabled={busy}>Discard</button>
			{#if liveOnly}<button
					type="button"
					onclick={() => (newExposure ? reviewSave() : applyLive())}
					class="primary"
					disabled={busy || environmentDirty}
					>{busy ? 'Applying…' : newExposure ? 'Review and apply' : 'Apply now'}</button
				>{:else}<button
					type="button"
					onclick={() => reviewSave()}
					class="primary"
					disabled={busy || environmentDirty}>Save only</button
				>{/if}
			{#if snapshot && draft && !liveOnly}<ApplyControl
					{snapshot}
					candidate={draft}
					label="Save & recreate"
					disabled={busy || environmentDirty}
					onqueued={() => void reload(false)}
				/>{/if}
		</div>{/if}
	<dialog
		bind:this={review}
		oncancel={(event) => {
			if (busy) event.preventDefault();
		}}
	>
		<h2>Save {changes.length} setting{changes.length === 1 ? '' : 's'}?</h2>
		<p>
			This saves the settings only. Nothing restarts. Settings with the Live policy apply at once;
			the others wait until you recreate DevHarbour.
		</p>
		<ul>
			{#each changes as key (key)}<li>
					<strong>{key}</strong><code
						>{JSON.stringify(
							key === 'restartPolicy'
								? snapshot?.config.restartPolicy
								: key === 'source'
									? snapshot?.config.source
									: snapshot?.config.settings[key]
						) ?? 'Unset'} → {JSON.stringify(
							key === 'restartPolicy'
								? draft?.restartPolicy
								: key === 'source'
									? draft?.source
									: draft?.settings[key]
						) ?? 'Default / unset'}</code
					>
				</li>{/each}
		</ul>
		{#if newExposure}<label class="approval"
				><input type="checkbox" bind:checked={allowExposure} /> I approve these remote-access /
				host-network settings. The shared password grants full operator access. Public MCP uses its
				separate bearer token.{#if autograntChange}
					Autogrant lets AI agents grant themselves access to your running containers, except
					DevHarbour itself, and to a DevHarbour browser that acts as you.{/if}</label
			>{/if}
		{#if error}<p role="alert" class="notice error">{error}</p>{/if}
		<div class="dialog-actions">
			<button type="button" disabled={busy} onclick={() => review?.close()}>Cancel</button><button
				type="button"
				class="primary"
				disabled={busy || (newExposure && !allowExposure)}
				onclick={confirmSave}>{busy ? 'Saving…' : 'Save only'}</button
			>
		</div>
	</dialog>
</div>

<style>
	.settings-app {
		--settings-bg: #2e3440;
		--settings-surface: #3b4252;
		--settings-edge: #4c566a;
		--settings-dim: #d8dee9;
		--settings-accent: #88c0d0;
		--settings-warn: #ebcb8b;
		--settings-on-accent: #2e3440;
		min-height: 100vh;
		background: var(--settings-bg);
		color: #eceff4;
		font:
			1rem/1.5 system-ui,
			sans-serif;
		padding-bottom: 9rem;
	}
	/* In the main area of the desktop layout: fill the area and scroll inside it. */
	.settings-app.embedded {
		min-height: 0;
		height: 100%;
		overflow: auto;
		padding-bottom: 0;
		/* The scale of the DevHarbour desktop: small text, compact controls, tinted buttons.
		   The parts of Settings read these variables; the phone layout keeps its larger sizes. */
		--s-help: 0.75rem;
		--s-control-h: 2.125rem;
		--s-control-text: 0.75rem;
		--s-button-h: 1.875rem;
		--s-button-pad: 0.375rem 0.75rem;
		--s-button-text: 0.75rem;
		--s-button-weight: 600;
		--s-button-bg: #434c5e;
		--s-button-fg: #88c0d0;
		--s-button-hover: #4c566a;
		--s-pad: 1rem;
		font-family: inherit;
		font-size: 0.875rem;
	}
	.settings-app.embedded.light {
		--s-button-bg: #e5e9f0;
		--s-button-fg: #5e81ac;
		--s-button-hover: #d8dee9;
	}
	.embedded h1 {
		font-size: 1.25rem;
		font-weight: 800;
		letter-spacing: normal;
	}
	.embedded h2 {
		font-size: 0.875rem;
	}
	.embedded .lede {
		margin-bottom: 1rem;
	}
	.embedded .legend {
		font-size: 0.75rem;
	}
	.embedded .dock {
		position: sticky;
		bottom: 0.75rem;
		margin: 0 1rem 0.75rem;
	}
	.heading {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}
	.reload {
		background: transparent;
		min-height: 0;
		padding: 0.35rem;
		color: var(--settings-dim);
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1.5rem;
		margin: 0.75rem 0 1rem;
		font-size: 0.8rem;
		color: var(--settings-dim);
	}
	.legend div {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	.legend dd {
		margin: 0;
	}
	.light {
		--settings-bg: #eceff4;
		--settings-surface: #ffffff;
		--settings-edge: #d8dee9;
		--settings-dim: #4c566a;
		--settings-accent: #5e81ac;
		--settings-warn: #5e81ac;
		--settings-on-accent: #eceff4;
		color: #2e3440;
	}
	header {
		background: var(--settings-surface);
		border-bottom: 1px solid var(--settings-edge);
	}
	.header-inner {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		width: 100%;
		margin: auto;
		padding: 0.85rem 1.5rem;
	}
	.brand-accent {
		color: var(--settings-accent);
	}
	.header-actions {
		margin-left: auto;
		display: flex;
		gap: 0.6rem;
		align-items: center;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		color: inherit;
	}
	.dim,
	.lede {
		color: var(--settings-dim);
	}
	.layout {
		display: grid;
		gap: 1.5rem;
		width: 100%;
		margin: auto;
		padding: 1.5rem;
	}
	nav {
		display: flex;
		overflow-x: auto;
		gap: 0.3rem;
	}
	/* The section menu looks like the main menu of DevHarbour. */
	nav button {
		background: transparent;
		color: inherit;
		font-weight: 400;
		white-space: nowrap;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.5rem;
		padding: 0 0.7rem;
		text-align: left;
		border-color: transparent;
		border-radius: 0.65rem;
		font-size: 0.875rem;
		transition:
			background-color 120ms ease,
			box-shadow 120ms ease,
			transform 120ms ease;
	}
	nav button:hover {
		background: #88c0d026;
	}
	nav button:active {
		transform: scale(0.98);
	}
	nav .active {
		background: #88c0d02e;
		box-shadow: inset 0 0 0 1px #88c0d059;
		font-weight: 600;
	}
	.dot {
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 100%;
		background: #d08770;
	}
	main {
		min-width: 0;
	}
	h1 {
		font-size: 1.65rem;
		font-weight: 650;
		letter-spacing: -0.03em;
	}
	h2 {
		font-size: 1.1rem;
		font-weight: 600;
	}
	.lede {
		margin: 0.25rem 0 1.5rem;
	}
	.panel {
		border: 1px solid var(--settings-edge);
		background: var(--settings-surface);
		border-radius: 0.75rem;
		box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
		overflow: hidden;
	}
	/* A menu of a field can extend below the panel. */
	.panel.fields {
		overflow: visible;
	}
	.unavailable {
		padding: 2rem;
		display: grid;
		gap: 1rem;
	}
	.notice {
		padding: 1rem;
		margin-bottom: 1rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
		font-size: 0.875rem;
	}
	.error {
		border-color: #bf616a;
	}
	.success {
		border-color: #a3be8c;
	}
	small {
		font-size: 0.75rem;
		color: var(--settings-dim);
		display: block;
	}
	code,
	pre {
		font-family: ui-monospace, monospace;
		font-size: 0.8rem;
	}
	.special,
	.password {
		padding: var(--s-pad, 1.2rem);
	}
	.special {
		border-bottom: 1px solid var(--settings-edge);
		display: grid;
		gap: 0.5rem;
	}
	label {
		display: block;
		font-weight: 600;
	}
	select,
	input:not([type='checkbox']) {
		width: 100%;
		min-height: var(--s-control-h, 2.75rem);
		background: var(--settings-bg);
		color: inherit;
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
		padding: 0.375rem 0.75rem;
		font-size: var(--s-control-text, 1rem);
	}
	.password {
		margin-top: 1rem;
		display: grid;
		gap: 0.6rem;
	}
	button {
		min-height: var(--s-button-h, 2.4rem);
		border: 1px solid var(--settings-edge);
		padding: var(--s-button-pad, 0.45rem 0.75rem);
		border-radius: 0.5rem;
		background: var(--s-button-bg, transparent);
		color: var(--s-button-fg, inherit);
		font-size: var(--s-button-text, inherit);
		font-weight: var(--s-button-weight, 400);
		cursor: pointer;
		transition: background-color 120ms ease;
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
	button:focus-visible,
	a:focus-visible,
	input:focus-visible,
	select:focus-visible,
	summary:focus-visible {
		outline: 2px solid var(--settings-accent);
		outline-offset: 3px;
	}
	.file-info {
		padding: 1rem;
	}
	.file-info p {
		padding: 0.6rem 0;
		display: grid;
		gap: 0.25rem;
		overflow-wrap: anywhere;
	}
	details {
		padding: 1rem;
		margin-top: 1rem;
	}
	summary {
		cursor: pointer;
	}
	details pre {
		overflow: auto;
		margin-top: 1rem;
	}
	.commands p {
		margin-top: 1rem;
	}
	.mirror {
		margin-top: 1rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.5rem;
		background: #2e3440;
		color: #eceff4;
		overflow: hidden;
	}
	.mirror-heading,
	.mirror-footer {
		display: flex;
		justify-content: space-between;
		padding: 0.75rem 1rem;
		font-size: 0.8rem;
		border-bottom: 1px solid #4c566a;
	}
	.mirror-heading small {
		color: #d8dee9;
	}
	.mirror pre {
		overflow: auto;
		max-height: 32rem;
		padding: 0.8rem 0;
		line-height: 1.7;
		color: #a3be8c;
	}
	.line-number {
		display: inline-block;
		width: 2.3rem;
		padding-right: 0.7rem;
		text-align: right;
		color: #d8dee9;
		user-select: none;
	}
	.line-changed {
		background: #d0877020;
		box-shadow: inset 2px 0 #d08770;
	}
	.mirror-footer {
		border-top: 1px solid #4c566a;
		border-bottom: 0;
		color: #d8dee9;
	}
	.dock {
		position: fixed;
		bottom: 1rem;
		left: 1rem;
		right: 1rem;
		width: auto;
		margin: auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
		padding: 0.8rem 1rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.7rem;
		background: var(--settings-surface);
		box-shadow: 0 1rem 3rem #2e344066;
	}
	.dock strong {
		margin-right: auto;
	}
	.dock span {
		font-size: 0.8rem;
		color: var(--settings-warn);
	}
	dialog {
		color: inherit;
		background: var(--settings-bg);
		border: 1px solid var(--settings-edge);
		border-radius: 0.7rem;
		padding: 1.5rem;
		width: min(38rem, calc(100vw - 2rem));
		max-height: 85vh;
		overflow-y: auto;
		margin: auto;
	}
	dialog::backdrop {
		background: #2e3440aa;
	}
	dialog ul {
		margin: 1rem 0;
		padding: 0.6rem;
		border: 1px solid var(--settings-edge);
		border-radius: 0.4rem;
		max-height: 35vh;
		overflow-y: auto;
	}
	dialog li {
		margin: 0.7rem 0;
	}
	dialog li code {
		display: block;
		overflow-wrap: anywhere;
		margin-top: 0.2rem;
		color: var(--settings-dim);
	}
	.approval {
		padding: 1rem;
		border: 1px solid #bf616a;
		border-radius: 0.4rem;
		font-size: 0.875rem;
	}
	.dialog-actions {
		margin-top: 1rem;
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
	}
	@media (min-width: 760px) {
		.layout {
			grid-template-columns: 200px minmax(0, 1fr);
		}
		nav {
			flex-direction: column;
			overflow: visible;
			align-self: start;
			position: sticky;
			top: 1rem;
		}
	}
	@media (min-width: 1280px) {
		.settings-app.embedded {
			height: 100%;
			overflow: hidden;
		}
		.settings-app:not(.embedded) {
			height: 100dvh;
		}
		.settings-app {
			display: flex;
			flex-direction: column;
			padding-bottom: 0;
			overflow: hidden;
		}
		.settings-app.has-draft .layout {
			padding-bottom: 6rem;
		}
		header {
			flex-shrink: 0;
		}
		.layout {
			flex: 1;
			min-height: 0;
			height: auto;
			margin: 0;
			padding-bottom: 1.5rem;
			gap: 0;
			main {
				overflow-y: auto;
				padding-right: 1.5rem;
				padding-left: 1.5rem;
			}
			/* Without a side column, keep the lines of text at a readable length. */
			main > * {
				max-width: 64rem;
			}
		}
	}
	@media (max-width: 600px) {
		.layout,
		.header-inner {
			padding: 1rem;
		}
		.header-inner .dim,
		.dock span {
			display: none;
		}
		.header-actions {
			gap: 0.25rem;
		}
		.dock {
			left: 0.5rem;
			right: 0.5rem;
			bottom: 0.5rem;
		}
		.dock strong {
			font-size: 0.875rem;
		}
	}
</style>

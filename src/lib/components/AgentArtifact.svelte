<!--
	Shows one HTML artifact of a session beside the chat, like a ClickUp artifact. The file is read
	as text through the bridge and rendered in an iframe srcdoc with sandbox="allow-scripts" only:
	it gets an opaque origin, no cookies and no dashboard access. An injected CSP blocks the network.
-->
<script lang="ts" module>
	/** Content Security Policy for artifacts: inline code and data URLs only, no network. */
	export const ARTIFACT_CSP =
		"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

	/** Put the CSP meta tag first in the head so that it applies before any artifact code. */
	export function withArtifactCsp(html: string): string {
		const meta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`;
		if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (tag) => `${tag}${meta}`);
		if (/<html[^>]*>/i.test(html))
			return html.replace(/<html[^>]*>/i, (tag) => `${tag}<head>${meta}</head>`);
		return `<!doctype html><head>${meta}</head>${html}`;
	}
</script>

<script lang="ts">
	import { Code2, Eye, Maximize2, Minimize2, RotateCw, X } from 'lucide-svelte';

	interface Props {
		session: string;
		/** Path relative to the session folder, for example artifacts/chart/index.html */
		path: string;
		/** Count of saves in this session; a change reloads the artifact */
		revision: number;
		wide: boolean;
		onWide: (wide: boolean) => void;
		onClose: () => void;
	}
	let { session, path, revision, wide, onWide, onClose }: Props = $props();

	let html = $state('');
	let failure = $state('');
	let loading = $state(false);
	let code = $state(false);
	let serial = 0;

	const name = $derived(path.replace(/^artifacts\//, '').replace(/\/index\.html?$/i, ''));
	const srcdoc = $derived(html ? withArtifactCsp(html) : '');

	/** Read the artifact text. A newer request wins over a slower older one. */
	async function load() {
		const mine = ++serial;
		loading = true;
		failure = '';
		try {
			const response = await fetch(
				`/api/ai/chat?${new URLSearchParams({ action: 'artifact', session, path })}`,
				{ cache: 'no-store' }
			);
			const body = await response.json().catch(() => ({}));
			if (mine !== serial) return;
			if (!response.ok) throw new Error(body.message ?? 'Cannot read the artifact.');
			html = typeof body.html === 'string' ? body.html : '';
		} catch (cause) {
			if (mine === serial)
				failure = cause instanceof Error ? cause.message : 'Cannot read the artifact.';
		} finally {
			if (mine === serial) loading = false;
		}
	}

	$effect(() => {
		void [session, path, revision];
		void load();
	});
</script>

<section
	class="flex h-full min-w-0 flex-col border-l border-[#d8dee9] bg-white dark:border-[#434c5e] dark:bg-[#2e3440] {wide
		? 'flex-[3]'
		: 'flex-[2]'}"
	aria-label="Artifact {name}"
>
	<header
		class="flex h-11 shrink-0 items-center gap-1 border-b border-[#d8dee9] px-3 dark:border-[#434c5e]"
	>
		<h2 class="min-w-0 flex-1 truncate font-semibold" title={path}>{name}</h2>
		<div
			class="flex rounded-lg bg-[#e5e9f0] p-0.5 dark:bg-[#3b4252]"
			role="radiogroup"
			aria-label="View"
		>
			{#each [{ value: false, label: 'Preview', icon: Eye }, { value: true, label: 'Code', icon: Code2 }] as option (option.label)}
				{@const Icon = option.icon}
				<button
					type="button"
					role="radio"
					aria-checked={code === option.value}
					class="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium {code ===
					option.value
						? 'bg-white shadow-[0_1px_2px_#0002] dark:bg-[#4c566a]'
						: 'opacity-70 hover:opacity-100'}"
					onclick={() => (code = option.value)}><Icon size={13} />{option.label}</button
				>
			{/each}
		</div>
		<button
			type="button"
			class="grid size-7 place-items-center rounded-md hover:bg-[#88c0d0]/15"
			aria-label="Reload the artifact"
			onclick={() => void load()}
			><RotateCw size={14} class={loading ? 'animate-spin' : ''} /></button
		>
		<button
			type="button"
			class="grid size-7 place-items-center rounded-md hover:bg-[#88c0d0]/15"
			aria-label={wide ? 'Make the artifact narrower' : 'Make the artifact wider'}
			onclick={() => onWide(!wide)}
			>{#if wide}<Minimize2 size={14} />{:else}<Maximize2 size={14} />{/if}</button
		>
		<button
			type="button"
			class="grid size-7 place-items-center rounded-md hover:bg-[#88c0d0]/15"
			aria-label="Close the artifact"
			onclick={onClose}><X size={15} /></button
		>
	</header>
	<div class="relative min-h-0 flex-1">
		{#if failure}
			<div class="grid h-full place-items-center p-6 text-center text-sm">
				<div>
					<p>{failure}</p>
					<button
						type="button"
						class="mt-3 h-8 rounded-lg border border-[#d8dee9] px-3 hover:bg-[#88c0d0]/15 dark:border-[#4c566a]"
						onclick={() => void load()}>Try again</button
					>
				</div>
			</div>
		{:else if code}
			<pre
				class="h-full overflow-auto bg-[#f8f9fb] p-4 font-mono text-xs leading-5 dark:bg-[#242933]">{html}</pre>
		{:else if srcdoc}
			<iframe
				title="Artifact {name}"
				class="h-full w-full bg-white"
				sandbox="allow-scripts"
				referrerpolicy="no-referrer"
				{srcdoc}
			></iframe>
		{:else if !loading}
			<p class="grid h-full place-items-center text-sm opacity-60">The artifact is empty.</p>
		{/if}
	</div>
</section>

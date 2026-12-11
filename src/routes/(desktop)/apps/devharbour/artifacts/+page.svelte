<script lang="ts">
	import { resolve } from '$app/paths';
	import { ArrowLeft, FileCode2, Layers, Search } from 'lucide-svelte';
	import { withArtifactCsp } from '$lib/agentArtifactPreview';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let query = $state('');
	const visible = $derived(
		data.pages.filter(({ name, session }) =>
			`${name} ${session ?? ''}`.toLowerCase().includes(query.trim().toLowerCase())
		)
	);

	/** Build a link to a Page or one version of it. */
	function queryFor(id: string, version?: string) {
		return `?${new URLSearchParams({ page: id, ...(version ? { version } : {}) })}`;
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- query links append search parameters to resolved paths -->
{#if data.detail}
	{@const detail = data.detail}
	<section class="flex h-full flex-col" aria-label="Page preview">
		<header class="flex flex-wrap items-center gap-3 border-b border-[#81a1c1]/30 p-3">
			<a
				href={resolve('/apps/devharbour/artifacts')}
				class="flex items-center gap-1 rounded px-2 py-1 hover:bg-[#88c0d0]/15"
				><ArrowLeft size={16} /> Library</a
			>
			<h2 class="min-w-0 flex-1 truncate font-semibold">{detail.name}</h2>
			{#if detail.session}<a
					class="rounded px-2 py-1 text-sm hover:bg-[#88c0d0]/15"
					href={`${resolve('/apps/devharbour/agent')}?${new URLSearchParams({ session: detail.session })}`}
					>Continue in Agent</a
				>{/if}
			<details class="relative z-10 text-sm">
				<summary class="cursor-pointer rounded px-2 py-1 hover:bg-[#88c0d0]/15">Versions</summary>
				<ul
					class="absolute right-0 max-h-72 w-max overflow-auto rounded-lg border border-[#81a1c1]/50 bg-[#eceff4] p-1 dark:bg-[#3b4252]"
				>
					{#each detail.versions as version (version.commit)}
						<li>
							<a
								aria-current={version.commit === detail.selected ? 'page' : undefined}
								class="block rounded px-3 py-2 font-mono hover:bg-[#88c0d0]/15 aria-[current=page]:font-bold"
								href={`${resolve('/apps/devharbour/artifacts')}${queryFor(detail.id, version.commit)}`}
								>{version.commit.slice(0, 8)} · {version.date.slice(0, 10)}</a
							>
						</li>
					{/each}
				</ul>
			</details>
		</header>
		<iframe
			class="min-h-0 w-full flex-1 border-0 bg-white"
			title={detail.name}
			sandbox="allow-scripts"
			referrerpolicy="no-referrer"
			srcdoc={withArtifactCsp(detail.html)}
		></iframe>
	</section>
{:else}
	<section class="h-full overflow-auto p-6" aria-label="Artifacts library">
		<div class="mx-auto max-w-6xl">
			<div class="mb-6 flex flex-wrap items-end justify-between gap-4">
				<div>
					<h2 class="text-2xl font-semibold">Library</h2>
					<p class="mt-1 text-sm opacity-75">Pages saved across Agent sessions.</p>
				</div>
				<label class="flex items-center gap-2 rounded-lg border border-[#81a1c1]/50 px-3 py-2">
					<Search size={16} /><input
						type="search"
						class="bg-transparent text-sm outline-none"
						placeholder="Search Pages"
						aria-label="Search Pages"
						bind:value={query}
					/>
				</label>
			</div>
			{#if visible.length}
				<ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
					{#each visible as item (item.id)}
						<li>
							<a
								class="block rounded-xl border border-[#81a1c1]/40 p-4 hover:border-[#81a1c1] hover:bg-[#88c0d0]/10"
								href={`${resolve('/apps/devharbour/artifacts')}${queryFor(item.id)}`}
								data-sveltekit-preload-data="off"
							>
								<div class="flex items-center gap-2 text-xs font-medium">
									<FileCode2 size={16} /> Page
								</div>
								<h3 class="mt-3 truncate font-semibold">{item.name}</h3>
								<p class="mt-1 font-mono text-xs opacity-75">
									{item.commit.slice(0, 8)} · {item.updated.slice(0, 10)}
								</p>
							</a>
						</li>
					{/each}
				</ul>
			{:else}
				<div
					class="grid justify-items-center gap-3 rounded-xl border border-dashed border-[#81a1c1]/50 p-12 text-center"
				>
					<Layers size={24} />
					<p>{query ? 'No Pages match your search.' : 'No Pages yet.'}</p>
					{#if !query}<a class="text-sm underline" href={resolve('/apps/devharbour/agent')}
							>Open Agent to create a Page</a
						>{/if}
				</div>
			{/if}
		</div>
	</section>
{/if}

<!-- eslint-enable svelte/no-navigation-without-resolve -->

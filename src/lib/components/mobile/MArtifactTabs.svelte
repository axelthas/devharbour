<script lang="ts">
	import { resolve } from '$app/paths';
	let { current }: { current: 'library' | 'marketplace' } = $props();
	const links = [
		{ id: 'library', label: 'Library', href: resolve('/mobile/artifacts') },
		{ id: 'marketplace', label: 'Marketplace', href: resolve('/mobile/artifacts/marketplace') }
	] as const;
</script>

<nav
	aria-label="Artifact views"
	class="mx-4 mb-3 grid grid-cols-2 rounded-[10px] bg-m-raised/70 p-[3px] text-sm font-semibold"
>
	{#each links as link (link.id)}
		<a
			href={link.href}
			data-sveltekit-preload-data="false"
			aria-current={current === link.id ? 'page' : undefined}
			class="grid min-h-11 place-items-center rounded-lg {current === link.id
				? 'bg-m-surface text-m-ink shadow-sm'
				: 'text-m-dim'}">{link.label}</a
		>
	{/each}
</nav>

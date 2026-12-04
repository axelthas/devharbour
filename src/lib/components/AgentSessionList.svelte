<!--
	Every Agent session, newest first, as in ClickUp Brain. Sessions that wait for an answer come
	first; the rest group by day. A dot shows a running session; the row menu renames, opens the
	session in the TUI or archives it.
-->
<script lang="ts">
	import {
		Archive,
		Ellipsis,
		PanelLeftClose,
		Pencil,
		Plus,
		Search,
		SquareTerminal,
		X
	} from 'lucide-svelte';
	import type { AgentSession } from '$lib/chatTypes';

	interface Props {
		sessions: AgentSession[];
		activeId: string | null;
		/** Display name of a container in Works in */
		labelOf: (name: string) => string;
		onOpen: (id: string | null) => void;
		onRename: (id: string) => void;
		onArchive: (id: string) => void;
		onTui: (id: string) => void;
		onHide: () => void;
	}
	let { sessions, activeId, labelOf, onOpen, onRename, onArchive, onTui, onHide }: Props = $props();
	let query = $state('');
	let menuFor = $state<string | null>(null);
	let now = $state(Date.now());

	const DAY = 86_400_000;
	/** Midnight of the day of a time, in local time. */
	const midnight = (time: number) => Date.parse(new Date(time).toDateString());
	/** The group label of a session's last change. */
	function dayOf(time: number): string {
		const days = Math.round((midnight(now) - midnight(time)) / DAY);
		if (days <= 0) return 'Today';
		if (days === 1) return 'Yesterday';
		if (days < 7) return 'Previous 7 days';
		return new Date(time).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
	}
	/** Clock time today, weekday this week, else a date. */
	function whenOf(time: number): string {
		const days = Math.round((midnight(now) - midnight(time)) / DAY);
		if (days <= 0)
			return new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
		if (days < 7) return new Date(time).toLocaleDateString(undefined, { weekday: 'short' });
		return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}
	const found = $derived.by(() => {
		const q = query.trim().toLowerCase();
		if (!q) return sessions;
		return sessions.filter((s) =>
			`${s.title} ${s.worksIn.map(labelOf).join(' ')}`.toLowerCase().includes(q)
		);
	});
	const groups = $derived.by(() => {
		const result: [string, AgentSession[]][] = [];
		const waiting = found.filter((s) => s.asks > 0);
		if (waiting.length) result.push(['Needs your answer', waiting]);
		for (const s of found.filter((x) => x.asks === 0)) {
			const label = dayOf(s.updated);
			const last = result[result.length - 1];
			if (last?.[0] === label) last[1].push(s);
			else result.push([label, [s]]);
		}
		return result;
	});

	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 60_000);
		return () => clearInterval(timer);
	});
	$effect(() => {
		if (!menuFor) return;
		const close = (event: MouseEvent) => {
			if (!(event.target as Element).closest?.('[data-session-menu]')) menuFor = null;
		};
		document.addEventListener('mousedown', close);
		return () => document.removeEventListener('mousedown', close);
	});
</script>

<aside
	class="flex h-full w-72 shrink-0 flex-col border-r border-[#d8dee9] dark:border-[#434c5e]"
	aria-label="Agent sessions"
>
	<div class="flex items-center gap-2 p-3">
		<button
			type="button"
			class="flex h-9 flex-1 items-center justify-center gap-2 rounded-lg border text-sm font-medium transition active:scale-95 {activeId ===
			null
				? 'border-[#88c0d0] bg-[#88c0d0]/20'
				: 'border-[#d8dee9] hover:bg-[#88c0d0]/15 dark:border-[#4c566a]'}"
			onclick={() => onOpen(null)}><Plus size={16} />New session</button
		>
		<button
			type="button"
			class="grid size-9 place-items-center rounded-lg opacity-70 hover:bg-[#88c0d0]/15 hover:opacity-100"
			aria-label="Hide sessions"
			title="Hide sessions"
			onclick={onHide}><PanelLeftClose size={16} /></button
		>
	</div>
	<label
		class="mx-3 mb-2 flex h-9 items-center gap-2 rounded-lg bg-[#e5e9f0] px-2.5 text-sm focus-within:ring-1 focus-within:ring-[#88c0d0] dark:bg-[#2e3440]"
	>
		<Search size={15} class="shrink-0 opacity-60" />
		<input
			bind:value={query}
			placeholder="Search sessions"
			aria-label="Search sessions"
			class="min-w-0 flex-1 bg-transparent outline-none placeholder:opacity-60"
		/>
		{#if query}<button
				type="button"
				class="rounded p-0.5 hover:bg-[#88c0d0]/20"
				aria-label="Clear search"
				onclick={() => (query = '')}><X size={14} /></button
			>{/if}
	</label>
	<div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
		{#each groups as [label, list] (label)}
			<section class="mt-2">
				<h3
					class="flex items-center gap-2 px-2.5 py-1.5 text-xs {label === 'Needs your answer'
						? 'font-semibold text-[#b48ead]'
						: 'opacity-70'}"
				>
					{label}{#if label === 'Needs your answer'}<span
							class="rounded-full bg-[#b48ead]/20 px-1.5 tabular-nums">{list.length}</span
						>{/if}
				</h3>
				<ul class="space-y-0.5">
					{#each list as s (s.id)}
						{@const active = s.id === activeId}
						<li class="group relative" data-session-menu>
							<button
								type="button"
								class="flex w-full items-start gap-2.5 rounded-lg py-2 pr-9 pl-2.5 text-left {active
									? 'bg-[#88c0d0]/20'
									: 'hover:bg-[#88c0d0]/10'}"
								aria-current={active ? 'true' : undefined}
								aria-label="{s.title || 'New session'}{s.asks
									? ', needs your answer'
									: s.busy
										? ', working'
										: ''}"
								onclick={() => onOpen(s.id)}
							>
								<span class="mt-1.5 grid size-2 shrink-0 place-items-center">
									{#if s.asks}<span
											class="session-live size-2 rounded-full bg-[#b48ead]"
											title="Waits for your answer"
										></span>
									{:else if s.busy}<span
											class="session-live size-2 rounded-full bg-[#88c0d0]"
											title="Running"
										></span>{/if}
								</span>
								<span class="min-w-0 flex-1">
									<span
										class="block truncate text-sm {active
											? 'font-semibold'
											: 'font-medium'} {s.title ? '' : 'italic opacity-70'}"
										>{s.title || 'New session'}</span
									>
									<span class="flex min-w-0 items-center gap-1.5 text-xs opacity-75">
										{#if s.asks}<span class="shrink-0 text-[#b48ead]">Needs your answer</span>
										{:else if s.busy}<span class="shrink-0 text-[#5e81ac] dark:text-[#88c0d0]"
												>Working</span
											>
										{:else}<span class="shrink-0 tabular-nums">{whenOf(s.updated)}</span>{/if}
										{#if s.worksIn.length}<span aria-hidden="true">·</span><span
												class="truncate font-mono">{s.worksIn.map(labelOf).join(', ')}</span
											>{/if}
									</span>
								</span>
							</button>
							<button
								type="button"
								class="absolute top-1.5 right-1 grid size-7 place-items-center rounded-md opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-[#88c0d0]/20 {menuFor ===
								s.id
									? 'opacity-100'
									: ''}"
								aria-label="Actions for {s.title || 'New session'}"
								aria-expanded={menuFor === s.id}
								onclick={() => (menuFor = menuFor === s.id ? null : s.id)}
								><Ellipsis size={16} /></button
							>
							{#if menuFor === s.id}
								<div
									role="menu"
									class="absolute top-9 right-1 z-30 w-48 rounded-xl border border-[#d8dee9] bg-[#eceff4] p-1 text-sm shadow-[0_1px_2px_#0003,0_16px_40px_#0004] dark:border-[#4c566a] dark:bg-[#3b4252]"
								>
									<button
										type="button"
										role="menuitem"
										class="menu-item"
										onclick={() => {
											menuFor = null;
											onRename(s.id);
										}}><Pencil size={15} />Rename</button
									>
									<button
										type="button"
										role="menuitem"
										class="menu-item"
										onclick={() => {
											menuFor = null;
											onTui(s.id);
										}}><SquareTerminal size={15} />Open in TUI</button
									>
									<button
										type="button"
										role="menuitem"
										class="menu-item"
										onclick={() => {
											menuFor = null;
											onArchive(s.id);
										}}><Archive size={15} />Archive</button
									>
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			</section>
		{/each}
		{#if !found.length}
			<p class="px-2.5 py-6 text-sm opacity-70">
				{query ? `No session matches “${query}”.` : 'No sessions yet. Start one with New session.'}
			</p>
		{/if}
	</div>
	<p class="border-t border-[#d8dee9] px-4 py-3 text-xs leading-5 opacity-70 dark:border-[#434c5e]">
		{sessions.length}
		{sessions.length === 1 ? 'session' : 'sessions'} on this DevHarbour. The TUI opens the same ones.
	</p>
</aside>

<style>
	.menu-item {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 0.6rem;
		border-radius: 0.5rem;
		padding: 0.45rem 0.6rem;
		text-align: left;
	}
	.menu-item:hover {
		background: #88c0d026;
	}
	.session-live {
		animation: session-breathe 3.2s ease-in-out infinite;
	}
	@keyframes session-breathe {
		0%,
		100% {
			opacity: 0.5;
			transform: scale(0.85);
		}
		50% {
			opacity: 1;
			transform: scale(1);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.session-live {
			animation: none;
		}
	}
</style>

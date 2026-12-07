<script lang="ts">
	/**
	 * Frame of a guided bootstrap dialog: header, an optional step rail with a summary,
	 * the pane, and a footer with an info line and the actions. Escape closes it.
	 */
	import type { Snippet } from 'svelte';
	import { Check, X, type Box } from 'lucide-svelte';

	interface Props {
		title: string;
		subtitle: string;
		icon: typeof Box;
		/**
		 * `wide` keeps one size for every step, so the dialog does not jump between steps.
		 * `compact` follows its content.
		 */
		size?: 'wide' | 'compact';
		/** 1-based step for the rail. 0 hides the rail. */
		step?: number;
		/** The current step ended badly: the rail marks it red. */
		bad?: boolean;
		summary?: { label: string; value: string }[];
		onClose: () => void;
		children: Snippet;
		info?: Snippet;
		actions: Snippet;
	}

	let {
		title,
		subtitle,
		icon: Icon,
		size = 'wide',
		step = 0,
		bad = false,
		summary = [],
		onClose,
		children,
		info,
		actions
	}: Props = $props();

	const STEPS = ['Solution', 'Configure', 'Review', 'Run'];

	function onKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		onClose();
	}
</script>

<svelte:window onkeydown={onKeydown} />

<div
	class="fixed inset-0 z-50 flex items-center justify-center bg-[#2e3440]/60 p-4 backdrop-blur-sm"
	role="presentation"
>
	<div
		class="flex w-full flex-col {size === 'wide'
			? 'h-[min(700px,calc(100vh-2rem))] max-w-[1080px]'
			: 'max-h-[calc(100vh-2rem)] max-w-3xl'} overflow-hidden rounded-2xl border border-[#d8dee9] bg-[#eceff4] shadow-2xl dark:border-[#4c566a] dark:bg-[#2e3440]"
		role="dialog"
		aria-modal="true"
		aria-label={title}
	>
		<header
			class="flex items-center gap-3 border-b border-[#d8dee9] bg-white px-5 py-3 dark:border-[#4c566a] dark:bg-[#3b4252]"
		>
			<span
				class="flex h-8 w-8 items-center justify-center rounded-lg bg-[#b48ead]/15 text-[#b48ead]"
			>
				<Icon size={16} />
			</span>
			<div class="min-w-0 flex-1">
				<h2 class="truncate text-sm font-bold text-[#2e3440] dark:text-[#eceff4]">{title}</h2>
				<p class="truncate text-[11px] text-[#4c566a] dark:text-[#d8dee9]/60">{subtitle}</p>
			</div>
			<button
				type="button"
				onclick={onClose}
				aria-label="Close"
				class="rounded-lg p-1.5 text-[#4c566a] transition-colors hover:bg-[#e5e9f0] dark:text-[#d8dee9]/70 dark:hover:bg-[#434c5e]"
			>
				<X size={16} />
			</button>
		</header>

		<div class="flex min-h-0 flex-1">
			{#if step > 0}
				<nav
					class="hidden w-44 shrink-0 flex-col gap-1 border-r border-[#d8dee9] px-3 py-4 md:flex dark:border-[#4c566a]"
					aria-label="Steps"
				>
					{#each STEPS as label, i (label)}
						{@const n = i + 1}
						{@const state = n < step ? 'done' : n === step ? (bad ? 'bad' : 'on') : 'todo'}
						<div
							class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs {state === 'on'
								? 'bg-white font-semibold text-[#2e3440] dark:bg-[#3b4252] dark:text-[#eceff4]'
								: state === 'bad'
									? 'bg-[#bf616a]/10 font-semibold text-[#bf616a]'
									: 'text-[#4c566a] dark:text-[#d8dee9]/60'}"
							aria-current={n === step ? 'step' : undefined}
						>
							<span
								class="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold {state ===
								'done'
									? 'bg-[#a3be8c] text-[#2e3440]'
									: state === 'on'
										? 'bg-[#88c0d0] text-[#2e3440]'
										: state === 'bad'
											? 'bg-[#bf616a] text-white'
											: 'bg-[#d8dee9] dark:bg-[#434c5e]'}"
							>
								{#if state === 'done'}<Check size={11} />{:else if state === 'bad'}<X
										size={11}
									/>{:else}{n}{/if}
							</span>
							{label}
						</div>
					{/each}
					{#if summary.length}
						<dl
							class="mt-4 space-y-2 border-t border-[#d8dee9] pt-3 text-[11px] dark:border-[#4c566a]"
						>
							{#each summary as item (item.label)}
								<div>
									<dt class="text-[#4c566a] dark:text-[#d8dee9]/50">{item.label}</dt>
									<dd
										class="truncate font-semibold text-[#2e3440] dark:text-[#eceff4]"
										title={item.value}
									>
										{item.value}
									</dd>
								</div>
							{/each}
						</dl>
					{/if}
				</nav>
			{/if}
			<section class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-5 py-4">
				{@render children()}
			</section>
		</div>

		<footer
			class="flex flex-wrap items-center gap-2 border-t border-[#d8dee9] bg-white px-5 py-3 dark:border-[#4c566a] dark:bg-[#3b4252]"
		>
			<span
				class="flex min-w-0 flex-1 items-center gap-1.5 truncate text-[11px] text-[#4c566a] dark:text-[#d8dee9]/60"
			>
				{#if info}{@render info()}{/if}
			</span>
			{@render actions()}
		</footer>
	</div>
</div>

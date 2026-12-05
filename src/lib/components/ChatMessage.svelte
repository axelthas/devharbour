<!--
	One transcript message. Model output is untrusted: it renders as sanitized Markdown without
	images. Reasoning folds to one line, code blocks carry their language and Copy, and DevHarbour
	MCP calls fold into one card per container.
-->
<script lang="ts">
	/* eslint-disable svelte/no-at-html-tags -- markdown() sanitizes all rendered HTML. */
	import { Marked } from 'marked';
	import sanitizeHtml from 'sanitize-html';
	import {
		Bot,
		Box,
		Check,
		ChevronRight,
		Code,
		Eye,
		Globe,
		Layers,
		Lightbulb,
		Plug,
		Square,
		X
	} from 'lucide-svelte';
	import {
		artifactOf,
		devharbourTool,
		progressOf,
		tokenTotal,
		stepOf,
		targetOf,
		type AgentStep,
		type ChatMessage,
		type ChatPart
	} from '$lib/chatTypes';

	interface Props {
		message: ChatMessage;
		/** Show the OpenCode label: the first reply after a user message */
		lead?: boolean;
		/** Display name of a model reference */
		modelName: (model: { id: string; providerID: string }) => string;
		/** Container behind a DevHarbour grant target ID */
		containerOf: (target: string) => { name: string; label: string } | undefined;
		/** Open the session panel with usage */
		onStats?: () => void;
		/** Open an artifact of this session */
		onOpenArtifact?: (path: string) => void;
		/** The OpenWork Gateway MCP server name */
		gateway?: string;
	}
	let {
		message,
		lead = false,
		modelName,
		containerOf,
		onStats,
		onOpenArtifact,
		gateway = 'openwork-cloud'
	}: Props = $props();

	type Item =
		| { kind: 'text' | 'reasoning'; key: string; text: string }
		| { kind: 'runs'; key: string; target?: string; steps: AgentStep[] }
		| { kind: 'tool'; key: string; name: string; status: string; arg: string; source: string }
		| { kind: 'html'; key: string; text: string }
		| { kind: 'artifact'; key: string; path: string; saves: number };

	/** Escape text for the code block renderer. */
	function escape(text: string): string {
		return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
	}
	const md = new Marked({
		renderer: {
			code({ text, lang }) {
				const language = (lang ?? '').split(/\s/)[0];
				const body =
					language === 'diff'
						? text
								.split('\n')
								.map((line) => {
									const kind = line.startsWith('+')
										? 'diff-add'
										: line.startsWith('-')
											? 'diff-del'
											: 'diff-same';
									return `<span class="${kind}">${escape(line) || ' '}</span>`;
								})
								.join('\n')
						: escape(text);
				return `<div class="code-block"><div class="code-head"><span class="code-lang">${escape(language || 'text')}</span><button type="button" class="code-copy">Copy</button></div><pre><code>${body}</code></pre></div>`;
			}
		}
	});
	/** Render Markdown without active HTML, images, unsafe links or external embeds. */
	function markdown(text: string): string {
		return sanitizeHtml(md.parse(text, { async: false }), {
			allowedTags: [
				'p',
				'br',
				'strong',
				'em',
				'del',
				'code',
				'pre',
				'blockquote',
				'ul',
				'ol',
				'li',
				'a',
				'h1',
				'h2',
				'h3',
				'h4',
				'h5',
				'h6',
				'hr',
				'table',
				'thead',
				'tbody',
				'tr',
				'th',
				'td',
				'div',
				'span',
				'button'
			],
			allowedAttributes: { a: ['href', 'title'], button: ['type'] },
			allowedClasses: {
				div: ['code-block', 'code-head'],
				span: ['code-lang', 'diff-add', 'diff-del', 'diff-same'],
				button: ['code-copy']
			},
			allowedSchemes: ['http', 'https', 'mailto'],
			allowProtocolRelative: false
		});
	}
	/** Copy a code block from its own button; the rendered HTML has no handlers. */
	function copyCode(event: MouseEvent) {
		const button = (event.target as Element | null)?.closest?.('.code-copy');
		if (!button) return;
		const code = button.closest('.code-block')?.querySelector('code')?.textContent ?? '';
		void navigator.clipboard?.writeText(code).catch(() => {});
		button.textContent = 'Copied';
		setTimeout(() => (button.textContent = 'Copy'), 1400);
	}

	/** Split reply text into Markdown and html code blocks; html blocks render as previews. */
	function segments(text: string, key: string): Item[] {
		const out: Item[] = [];
		let at = 0;
		for (const m of text.matchAll(/```html[^\n]*\n([\s\S]*?)```/g)) {
			const before = text.slice(at, m.index);
			if (before.trim()) out.push({ kind: 'text', key: `${key}-${at}`, text: before });
			out.push({ kind: 'html', key: `${key}-h${m.index}`, text: m[1] });
			at = (m.index ?? 0) + m[0].length;
		}
		const rest = text.slice(at);
		if (rest.trim()) out.push({ kind: 'text', key: `${key}-${at}`, text: rest });
		return out;
	}
	/** The first short string argument of a tool call, for its one-line summary. */
	function argOf(part: ChatPart): string {
		const input = (part.state?.input ?? {}) as Record<string, unknown>;
		const value = Object.values(input).find((v) => typeof v === 'string' && v.trim());
		return typeof value === 'string' ? value.replace(/\s+/g, ' ').slice(0, 160) : '';
	}

	/**
	 * Group DevHarbour calls by container. A read_output call folds into the command it reads, by
	 * execution or shell ID, so a long build is one row with a count, not one card per poll.
	 */
	function itemsOf(parts: ChatPart[]): Item[] {
		const items: Item[] = [];
		const executions: Record<string, AgentStep> = {};
		const artifacts: Record<string, Extract<Item, { kind: 'artifact' }>> = {};
		parts.forEach((part, index) => {
			const key = `${message.id}-${index}`;
			if (part.type === 'text') {
				if (part.text?.trim()) items.push(...segments(part.text, key));
				return;
			}
			if (part.type === 'reasoning') {
				if (part.text?.trim()) items.push({ kind: 'reasoning', key, text: part.text });
				return;
			}
			if (part.type !== 'tool') return;
			const artifact = artifactOf(part);
			if (artifact) {
				const seen = artifacts[artifact];
				if (seen) seen.saves += 1;
				else
					items.push((artifacts[artifact] = { kind: 'artifact', key, path: artifact, saves: 1 }));
				return;
			}
			const tool = devharbourTool(part.name);
			if (!tool) {
				const name = part.name ?? 'Tool';
				items.push({
					kind: 'tool',
					key,
					name: name.startsWith(`${gateway}_`) ? name.slice(gateway.length + 1) : name,
					status: part.state?.status ?? 'starting',
					arg: argOf(part),
					source: name.startsWith(`${gateway}_`)
						? 'gateway'
						: ['websearch', 'webfetch'].includes(name)
							? 'web'
							: 'other'
				});
				return;
			}
			const step = stepOf(part);
			if (tool === 'read_output') {
				const input = (part.state?.input ?? {}) as Record<string, unknown>;
				const read =
					typeof input.execution_id === 'string' ? executions[input.execution_id] : undefined;
				if (read) {
					read.reads += 1;
					if (step.output && !step.running)
						read.output = `${read.output}\n${step.output}`.trimStart();
					read.running = step.running;
					if (!step.running) {
						read.still = step.still;
						if (step.exit !== undefined) read.exit = step.exit;
						read.failed = step.failed;
					}
					return;
				}
			}
			if (step.exec) executions[step.exec] = step;
			const target = targetOf(part);
			const last = items[items.length - 1];
			if (last?.kind === 'runs' && (target === undefined || last.target === target)) {
				last.steps.push(step);
				last.target ??= target;
			} else items.push({ kind: 'runs', key, target, steps: [step] });
		});
		return items;
	}
	/** Wrap model HTML so it cannot load anything from the network. */
	function sandboxed(html: string): string {
		const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">`;
		return `${csp}${html}`;
	}
	/** Duration as 21 s or 1 m 52 s. */
	function duration(ms: number): string {
		const s = Math.max(0, Math.round(ms / 1000));
		return s < 60 ? `${s} s` : `${Math.floor(s / 60)} m ${s % 60} s`;
	}
	/** 8.2k or 1.3M tokens. */
	function compact(n: number): string {
		return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${n}`;
	}
	let htmlCode = $state<Record<string, boolean>>({});
	const items = $derived(itemsOf(message.content ?? []));
	const userText = $derived(message.text ?? '');
	let openSteps = $state<Record<string, boolean>>({});
	let closedRuns = $state<Record<string, boolean>>({});
	let openThoughts = $state<Record<string, boolean>>({});
</script>

{#if message.type === 'user'}
	<article
		class="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-[#88c0d0]/25 px-4 py-2.5 dark:bg-[#88c0d0]/15"
		aria-label="Your message"
	>
		<div class="text-[15px] leading-7 break-words whitespace-pre-wrap">{userText}</div>
	</article>
{:else if message.type === 'assistant'}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<article class="max-w-full space-y-3" aria-label="OpenCode response" onclick={copyCode}>
		{#if lead}
			<div class="flex items-center gap-2 pt-1 text-sm font-medium">
				<span class="grid size-6 place-items-center rounded-lg bg-[#b48ead]/20"
					><Bot size={14} class="text-[#b48ead]" /></span
				>OpenCode
			</div>
		{/if}
		{#each items as item (item.key)}
			{#if item.kind === 'text'}
				<div class="chat-markdown text-[15px] leading-7 break-words">
					{@html markdown(item.text)}
				</div>
			{:else if item.kind === 'reasoning'}
				<div>
					<button
						type="button"
						class="flex items-center gap-1.5 py-0.5 text-sm text-[#4c566a] hover:text-[#2e3440] dark:text-[#d8dee9]/70 dark:hover:text-[#eceff4]"
						aria-expanded={Boolean(openThoughts[item.key])}
						onclick={() => (openThoughts[item.key] = !openThoughts[item.key])}
					>
						<Lightbulb size={14} /> Reasoning
						<ChevronRight
							size={14}
							class="transition {openThoughts[item.key] ? 'rotate-90' : ''}"
						/>
					</button>
					{#if openThoughts[item.key]}
						<div
							class="chat-markdown mt-1 border-l-2 border-[#d8dee9] pl-3 text-sm leading-6 opacity-75 dark:border-[#4c566a]"
						>
							{@html markdown(item.text)}
						</div>
					{/if}
				</div>
			{:else if item.kind === 'runs'}
				{@const container = item.target ? containerOf(item.target) : undefined}
				{@const running = item.steps.some((step) => step.running || step.still)}
				<section
					class="overflow-hidden rounded-xl border bg-white/40 dark:bg-[#2e3440]/40 {running
						? 'border-[#88c0d0]/60'
						: 'border-[#d8dee9] dark:border-[#434c5e]'}"
					aria-label="Commands in {container?.name ?? 'a container'}"
				>
					<button
						type="button"
						class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[#88c0d0]/10"
						aria-expanded={!closedRuns[item.key]}
						onclick={() => (closedRuns[item.key] = !closedRuns[item.key])}
					>
						<Box size={15} class="shrink-0 text-[#81a1c1]" />
						{#if item.target}
							<span class="shrink-0 opacity-80">Worked in</span>
							<span class="truncate font-mono font-medium">{container?.name ?? item.target}</span>
							{#if container?.label}<span class="hidden truncate opacity-60 sm:inline"
									>· {container.label}</span
								>{/if}
						{:else}
							<span class="shrink-0 opacity-80">DevHarbour</span>
						{/if}
						<span class="flex-1"></span>
						{#if running}
							<span class="flex shrink-0 items-center gap-1.5 text-[#5e81ac] dark:text-[#88c0d0]"
								><span class="agent-live size-1.5 rounded-full bg-current"></span>Running</span
							>
						{:else}
							<span class="shrink-0 tabular-nums opacity-60"
								>{item.steps.length} {item.steps.length === 1 ? 'step' : 'steps'}</span
							>
						{/if}
						<ChevronRight
							size={15}
							class="shrink-0 opacity-60 transition {closedRuns[item.key] ? '' : 'rotate-90'}"
						/>
					</button>
					{#if !closedRuns[item.key]}
						<ul>
							{#each item.steps as step (step.id)}
								{@const tail = step.output.trimEnd().split('\n').slice(-3)}
								{@const progress = step.running || step.still ? progressOf(step.output) : undefined}
								<li class="border-t border-[#d8dee9] dark:border-[#434c5e]">
									<button
										type="button"
										class="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm enabled:hover:bg-[#88c0d0]/10"
										disabled={!step.output || step.shell}
										title={step.goal}
										aria-expanded={Boolean(openSteps[step.id])}
										onclick={() => (openSteps[step.id] = !openSteps[step.id])}
									>
										<span class="grid size-4 shrink-0 place-items-center">
											{#if step.shell}<span class="size-2 rounded-full bg-[#a3be8c]"></span>
											{:else if step.running}<span
													class="size-3.5 animate-spin rounded-full border-2 border-[#88c0d0]/30 border-t-[#88c0d0]"
												></span>
											{:else if step.still}<span class="agent-live size-2 rounded-full bg-[#88c0d0]"
												></span>
											{:else if step.failed}<X size={14} class="text-[#bf616a]" />
											{:else}<Check size={14} class="text-[#a3be8c]" />{/if}
										</span>
										<span
											class="min-w-0 flex-1 truncate font-mono {step.tool === 'execute'
												? ''
												: 'opacity-70'}"
											>{#if step.tool === 'execute'}<span class="opacity-60"
													>$
												</span>{/if}{step.command}</span
										>
										{#if step.reads}<span
												class="shrink-0 rounded-md bg-[#d8dee9]/70 px-1.5 text-xs tabular-nums dark:bg-[#4c566a]/70"
												title="read_output calls folded into this command"
												>read output ×{step.reads}</span
											>{/if}
										{#if step.shell}<span class="shrink-0 font-mono text-xs opacity-60"
												>open · idle</span
											>
										{:else if progress}<span
												class="shrink-0 font-mono text-xs tabular-nums opacity-70"
												>{progress[0]}/{progress[1]}</span
											>
										{:else if step.still}<span class="shrink-0 text-xs opacity-70">running</span>
										{:else if step.exit !== undefined && step.exit !== 0}<span
												class="shrink-0 font-mono text-[#bf616a]">exit {step.exit}</span
											>{/if}
									</button>
									{#if progress}
										<div
											class="mr-3 mb-1 ml-9 h-1 overflow-hidden rounded-full bg-[#d8dee9] dark:bg-[#434c5e]"
										>
											<div
												class="h-full rounded-full bg-[#88c0d0] transition-[width] duration-500"
												style:width="{(progress[0] / progress[1]) * 100}%"
											></div>
										</div>
									{/if}
									{#if (step.running || step.still) && step.output && !openSteps[step.id]}
										<div
											class="truncate pr-3 pb-2 pl-9 font-mono text-xs leading-5 opacity-70"
											aria-live="polite"
										>
											{#each tail as line, index (index)}<div class="truncate">
													{line || ' '}
												</div>{/each}
										</div>
									{:else if openSteps[step.id]}
										<pre class="tool-output mx-3 mb-3 ml-9">{#if step.goal}<span
													class="block font-sans opacity-70">{step.goal}</span
												>{/if}{step.output}</pre>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			{:else if item.kind === 'tool'}
				<p
					class="flex items-center gap-2.5 rounded-xl border border-[#d8dee9] px-3 py-2 text-sm dark:border-[#434c5e]"
					title={item.source === 'gateway' ? `OpenWork Gateway · ${gateway}` : undefined}
				>
					{#if item.source === 'web'}<Globe size={15} class="shrink-0 text-[#8fbcbb]" />
					{:else if item.source === 'gateway'}<Plug size={15} class="shrink-0 text-[#b48ead]" />
					{:else}<Square size={13} class="shrink-0 opacity-60" />{/if}
					<span class="shrink-0 font-mono">{item.name}</span>
					<span class="min-w-0 flex-1 truncate opacity-60">{item.arg}</span>
					{#if item.status === 'error'}<X size={14} class="shrink-0 text-[#bf616a]" />
					{:else if item.status === 'completed'}<Check size={14} class="shrink-0 text-[#a3be8c]" />
					{:else}<span
							class="size-3.5 shrink-0 animate-spin rounded-full border-2 border-[#88c0d0]/30 border-t-[#88c0d0]"
						></span>{/if}
				</p>
			{:else if item.kind === 'html'}
				<div
					class="overflow-hidden rounded-xl border border-[#d8dee9] dark:border-[#434c5e]"
					data-html-preview
				>
					<div
						class="flex h-9 items-center gap-1 border-b border-[#d8dee9] pr-1.5 pl-3 text-xs dark:border-[#434c5e]"
					>
						<span class="font-mono opacity-70">html</span><span class="flex-1"></span>
						<button
							type="button"
							class="flex h-7 items-center gap-1.5 rounded-md px-2 hover:bg-[#88c0d0]/15"
							aria-pressed={!htmlCode[item.key]}
							onclick={() => (htmlCode[item.key] = false)}><Eye size={13} />Preview</button
						>
						<button
							type="button"
							class="flex h-7 items-center gap-1.5 rounded-md px-2 hover:bg-[#88c0d0]/15"
							aria-pressed={Boolean(htmlCode[item.key])}
							onclick={() => (htmlCode[item.key] = true)}><Code size={13} />Code</button
						>
					</div>
					{#if htmlCode[item.key]}
						<pre class="tool-output m-0 rounded-none">{item.text}</pre>
					{:else}
						<iframe
							title="HTML preview from OpenCode"
							srcdoc={sandboxed(item.text)}
							sandbox="allow-scripts"
							class="block h-72 w-full resize-y border-0 bg-white"
						></iframe>
					{/if}
				</div>
			{:else if item.kind === 'artifact'}
				<button
					type="button"
					class="flex w-full items-center gap-3 rounded-xl border border-[#d8dee9] p-3 text-left hover:border-[#b48ead]/60 hover:bg-[#b48ead]/10 dark:border-[#434c5e]"
					onclick={() => onOpenArtifact?.(item.path)}
				>
					<span class="grid size-10 shrink-0 place-items-center rounded-lg bg-[#b48ead]/15"
						><Layers size={18} class="text-[#b48ead]" /></span
					>
					<span class="min-w-0 flex-1">
						<span class="block truncate font-medium"
							>{item.path.split('/').slice(-2, -1)[0] ?? item.path}</span
						>
						<span class="block truncate font-mono text-xs opacity-60"
							>{item.path} · {item.saves} {item.saves === 1 ? 'save' : 'saves'}</span
						>
					</span>
					<span class="flex shrink-0 items-center gap-1 text-sm text-[#b48ead]"
						>Open<ChevronRight size={15} /></span
					>
				</button>
			{/if}
		{/each}
		{#if message.error}<p class="text-sm text-[#bf616a]">
				{message.error.message ?? 'OpenCode encountered an error.'}
			</p>{/if}
		{#if message.model && message.time?.completed}
			<button
				type="button"
				class="text-xs tabular-nums opacity-60 hover:opacity-100"
				title="Show session usage"
				onclick={() => onStats?.()}
			>
				{modelName(message.model)} · {message.agent === 'plan'
					? 'Plan'
					: 'Build'}{#if message.time.created}
					· {duration(
						message.time.completed - message.time.created
					)}{/if}{#if tokenTotal(message.tokens)}
					· {compact(tokenTotal(message.tokens))} tokens{/if}{#if message.cost}
					· ${message.cost.toFixed(2)}{/if}
			</button>
		{/if}
	</article>
{:else if message.type === 'idle' && message.outcome === 'failed'}
	<p role="status" class="text-sm text-[#bf616a]">
		{message.error?.message ?? 'OpenCode could not complete this turn.'}
	</p>
{/if}

<style>
	.tool-output {
		max-height: 18rem;
		overflow: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		border-radius: 0.5rem;
		padding: 0.6rem 0.75rem;
		background: #2e344010;
		font-size: 0.75rem;
		line-height: 1.25rem;
	}
	:global(.dark) .tool-output {
		background: #242933;
	}
	.agent-live {
		animation: agent-breathe 3.2s ease-in-out infinite;
	}
	@keyframes agent-breathe {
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
	.chat-markdown :global(p) {
		margin: 0.5rem 0;
	}
	.chat-markdown :global(:not(pre) > code) {
		border-radius: 0.35rem;
		background: #d8dee980;
		padding: 0.1rem 0.35rem;
		font-size: 0.85em;
	}
	:global(.dark) .chat-markdown :global(:not(pre) > code) {
		background: #434c5e;
	}
	.chat-markdown :global(code) {
		font-family: ui-monospace, monospace;
	}
	.chat-markdown :global(.code-block) {
		margin: 0.75rem 0;
		overflow: hidden;
		border: 1px solid #d8dee9;
		border-radius: 0.75rem;
		background: #f6f8fb;
	}
	:global(.dark) .chat-markdown :global(.code-block) {
		border-color: #434c5e;
		background: #242933;
	}
	.chat-markdown :global(.code-head) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		border-bottom: 1px solid #d8dee9;
		padding: 0.25rem 0.4rem 0.25rem 0.75rem;
		font-family: ui-monospace, monospace;
		font-size: 0.75rem;
		opacity: 0.85;
	}
	:global(.dark) .chat-markdown :global(.code-head) {
		border-color: #434c5e;
	}
	.chat-markdown :global(.code-copy) {
		border-radius: 0.35rem;
		padding: 0.15rem 0.5rem;
		font-family: inherit;
	}
	.chat-markdown :global(.code-copy:hover) {
		background: #88c0d026;
	}
	.chat-markdown :global(pre) {
		overflow-x: auto;
		padding: 0.6rem 0.75rem;
		font-size: 0.8125rem;
		line-height: 1.5rem;
	}
	.chat-markdown :global(.diff-add) {
		display: inline-block;
		min-width: 100%;
		background: #a3be8c26;
		color: #4f7a3a;
	}
	:global(.dark) .chat-markdown :global(.diff-add) {
		color: #a3be8c;
	}
	.chat-markdown :global(.diff-del) {
		display: inline-block;
		min-width: 100%;
		background: #bf616a26;
		color: #a3434c;
	}
	:global(.dark) .chat-markdown :global(.diff-del) {
		color: #e0858d;
	}
	.chat-markdown :global(a) {
		text-decoration: underline;
		color: #5e81ac;
	}
	:global(.dark) .chat-markdown :global(a) {
		color: #88c0d0;
	}
	.chat-markdown :global(ul),
	.chat-markdown :global(ol) {
		margin: 0.5rem 0;
		padding-left: 1.5rem;
		list-style: revert;
	}
	.chat-markdown :global(h1),
	.chat-markdown :global(h2),
	.chat-markdown :global(h3) {
		margin: 0.75rem 0 0.3rem;
		font-weight: 700;
	}
	.chat-markdown :global(blockquote) {
		border-left: 3px solid #88c0d0;
		padding-left: 0.8rem;
	}
</style>

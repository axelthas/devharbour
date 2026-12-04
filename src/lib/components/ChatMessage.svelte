<!-- Render untrusted model output as sanitized Markdown. Never load remote images. -->
<script lang="ts">
	/* eslint-disable svelte/no-at-html-tags -- markdown() sanitizes all rendered HTML. */
	import { marked } from 'marked';
	import sanitizeHtml from 'sanitize-html';
	import type { ChatMessage } from '$lib/chatTypes';

	let { message }: { message: ChatMessage } = $props();
	/** Render Markdown without active HTML, images, unsafe links or external embeds. */
	function markdown(text: string): string {
		return sanitizeHtml(marked.parse(text, { async: false }), {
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
				'td'
			],
			allowedAttributes: { a: ['href', 'title'] },
			allowedSchemes: ['http', 'https', 'mailto'],
			allowProtocolRelative: false
		});
	}
	/** Format tool inputs and results without interpreting them as HTML. */
	function details(value: unknown): string {
		if (value === undefined || value === null) return '';
		return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
	}
</script>

{#if message.type === 'user'}
	<article
		class="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-[#d8dee9] px-4 py-3 dark:bg-[#434c5e]"
		aria-label="Your message"
	>
		<div class="text-sm break-words whitespace-pre-wrap">{message.text}</div>
	</article>
{:else if message.type === 'assistant'}
	<article class="max-w-full space-y-3" aria-label="OpenCode response">
		{#each message.content ?? [] as part, index (`${message.id}-${index}`)}
			{#if part.type === 'text'}
				<div class="chat-markdown text-sm leading-relaxed break-words">
					{@html markdown(part.text ?? '')}
				</div>
			{:else if part.type === 'reasoning'}
				<details class="rounded-lg border border-[#d8dee9] p-3 text-sm dark:border-[#434c5e]">
					<summary class="cursor-pointer font-medium">Reasoning</summary>
					<div class="chat-markdown mt-2 break-words opacity-80">
						{@html markdown(part.text ?? '')}
					</div>
				</details>
			{:else if part.type === 'tool'}
				<details class="rounded-lg border border-[#d8dee9] p-3 text-sm dark:border-[#434c5e]">
					<summary class="cursor-pointer font-medium"
						>{part.name ?? 'Tool'}
						<span class="font-normal opacity-60">{part.state?.status ?? 'starting'}</span></summary
					>
					{#if part.state?.input}<p class="mt-2 text-xs font-semibold opacity-60">Input</p>
						<pre class="tool-output">{details(part.state.input)}</pre>{/if}
					{#if part.state?.content}<p class="mt-2 text-xs font-semibold opacity-60">Output</p>
						<pre class="tool-output">{details(part.state.content)}</pre>{/if}
					{#if part.state?.error}<p class="mt-2 text-[#bf616a]">
							{part.state.error.message ?? details(part.state.error)}
						</p>{/if}
				</details>
			{/if}
		{/each}
		{#if message.error}<p class="text-sm text-[#bf616a]">
				{message.error.message ?? 'OpenCode encountered an error.'}
			</p>{/if}
	</article>
{:else if message.type === 'idle' && message.outcome === 'failed'}
	<p role="status" class="text-sm text-[#bf616a]">
		{message.error?.message ?? 'OpenCode could not complete this turn.'}
	</p>
{/if}

<style>
	.tool-output {
		margin-top: 0.35rem;
		max-height: 18rem;
		overflow: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		border-radius: 0.35rem;
		padding: 0.65rem;
		background: #2e344010;
		font-size: 0.75rem;
	}
	:global(.dark) .tool-output {
		background: #2e3440;
	}
	.chat-markdown :global(p) {
		margin: 0.5rem 0;
	}
	.chat-markdown :global(pre) {
		overflow-x: auto;
		border-radius: 0.5rem;
		padding: 0.8rem;
		background: #2e344010;
	}
	:global(.dark) .chat-markdown :global(pre) {
		background: #242933;
	}
	.chat-markdown :global(code) {
		font-family: monospace;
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

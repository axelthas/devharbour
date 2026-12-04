<!-- Keep both views mounted while switching so neither the chat nor TUI is interrupted. -->
<script lang="ts">
	import NativeChat from './NativeChat.svelte';
	import AgentTerminal from './AgentTerminal.svelte';
	import { MessageSquare, Terminal } from 'lucide-svelte';

	interface Props {
		workspaceRoot: string;
		visible: boolean;
	}
	let { workspaceRoot, visible }: Props = $props();
	let mode = $state<'chat' | 'tui'>('chat');
	let terminalOpened = $state(false);
</script>

<div
	class="flex h-full min-h-0 flex-col bg-[#eceff4] text-[#2e3440] dark:bg-[#2e3440] dark:text-[#eceff4]"
>
	<div
		class="flex shrink-0 items-center gap-1 border-b border-[#d8dee9] px-4 py-2 dark:border-[#434c5e]"
		role="group"
		aria-label="Agent view"
	>
		<button
			type="button"
			class:chosen={mode === 'chat'}
			class="view-button"
			aria-pressed={mode === 'chat'}
			onclick={() => (mode = 'chat')}><MessageSquare size={15} /> Chat</button
		>
		<button
			type="button"
			class:chosen={mode === 'tui'}
			class="view-button"
			aria-pressed={mode === 'tui'}
			onclick={() => {
				terminalOpened = true;
				mode = 'tui';
			}}><Terminal size={15} /> TUI</button
		>
	</div>
	<div class="relative min-h-0 flex-1">
		<div class="absolute inset-0" hidden={mode !== 'chat'} inert={mode !== 'chat'}>
			<NativeChat {workspaceRoot} visible={visible && mode === 'chat'} />
		</div>
		{#if terminalOpened}<div
				class="absolute inset-0"
				hidden={mode !== 'tui'}
				inert={mode !== 'tui'}
			>
				<AgentTerminal {workspaceRoot} visible={visible && mode === 'tui'} />
			</div>{/if}
	</div>
</div>

<style>
	.view-button {
		display: flex;
		gap: 0.4rem;
		align-items: center;
		border-radius: 0.375rem;
		padding: 0.4rem 0.7rem;
		font-size: 0.8rem;
	}
	.view-button:hover {
		background: #88c0d026;
	}
	.view-button.chosen {
		background: #88c0d033;
		font-weight: 600;
	}
</style>

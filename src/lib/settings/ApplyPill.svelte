<script lang="ts">
	/**
	 * The apply policy of one setting. Every setting shows exactly one pill, so the
	 * operator knows the cost of a change before making it.
	 */
	import { APPLY_POLICIES, type ApplyPolicy } from './types';
	interface Props {
		policy: string;
	}
	let { policy }: Props = $props();
	const known = $derived((policy in APPLY_POLICIES ? policy : 'recreate') as ApplyPolicy);
</script>

<span class="pill {known}" title={APPLY_POLICIES[known].effect}>{APPLY_POLICIES[known].label}</span>

<style>
	.pill {
		display: inline-flex;
		align-items: center;
		border: 1px solid;
		border-radius: 1rem;
		padding: 0.05rem 0.5rem;
		font-size: 0.75rem;
		font-weight: 500;
		line-height: 1.4;
		white-space: nowrap;
	}
	.live {
		color: var(--settings-live, #a3be8c);
		border-color: color-mix(in srgb, var(--settings-live, #a3be8c) 45%, transparent);
		background: color-mix(in srgb, var(--settings-live, #a3be8c) 10%, transparent);
	}
	.recreate {
		color: var(--settings-recreate, #d08770);
		border-color: color-mix(in srgb, var(--settings-recreate, #d08770) 45%, transparent);
		background: color-mix(in srgb, var(--settings-recreate, #d08770) 10%, transparent);
	}
</style>

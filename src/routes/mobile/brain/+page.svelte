<script lang="ts">
	/** Phone layout for shared Brain tool history and grant controls. */
	import type { Attachment } from 'svelte/attachments';
	import { BrainCircuit, Check, Clock, ClockPlus } from 'lucide-svelte';
	import { page } from '$app/state';
	import BrainToolHistory from '$lib/components/BrainToolHistory.svelte';
	import { formatRemaining, useBrainAccess } from '$lib/brainAccess.svelte';
	import { buildActivity, type BrainActivityGroup } from '$lib/brainActivity';
	import { clockTime, durationLabel, formatCountdown, isEndingSoon } from '$lib/brainAlerts';
	import { BRAIN_GRANT_MINUTES, type BrainGrantMinutes } from '$lib/brainTypes';
	import MButton from '$lib/components/mobile/MButton.svelte';
	import { errorMessage } from '$lib/requests';
	import MConfirm from '$lib/components/mobile/MConfirm.svelte';
	import MGroup from '$lib/components/mobile/MGroup.svelte';
	import MNavBar from '$lib/components/mobile/MNavBar.svelte';
	import MRow from '$lib/components/mobile/MRow.svelte';
	import MSheet from '$lib/components/mobile/MSheet.svelte';

	const brain = useBrainAccess();
	const activity = $derived(buildActivity(brain?.status ?? null));
	let revoking = $state<BrainActivityGroup | null>(null);
	/** Grant whose Extend access sheet is open, and the selected duration */
	let extending = $state<string | null>(null);
	let choice = $state<BrainGrantMinutes>(60);
	const extendGrant = $derived(
		brain?.status?.grants.find((grant) => grant.id === extending) ?? null
	);
	const anyEnding = $derived(
		(brain?.status?.grants ?? []).some((grant) => isEndingSoon(grant, brain?.now ?? Date.now()))
	);

	// Status polls run every five seconds; an ending grant's countdown ticks every second.
	$effect(() => {
		if (!anyEnding || !brain) return;
		const timer = setInterval(() => brain.tick(), 1000);
		return () => clearInterval(timer);
	});

	/** The `?extend=` link that already opened the sheet; status polls must not reopen it. */
	let handledLink = '';

	// The Brain strip's Extend button links here with ?extend=<grant>.
	$effect(() => {
		const requested = page.url.searchParams.get('extend') ?? '';
		if (!requested || requested === handledLink) return;
		if (!brain?.status?.grants.some((grant) => grant.id === requested)) return;
		handledLink = requested;
		openExtend(requested);
	});

	/** Open the sheet with Brain's requested duration, else one hour. */
	function openExtend(grantId: string) {
		const grant = brain?.status?.grants.find((item) => item.id === grantId);
		choice = grant?.timeRequest?.minutes ?? 60;
		failure = '';
		extending = grantId;
	}

	/** Extend by the selected duration; asks for notifications once. */
	async function confirmExtend(minutes: BrainGrantMinutes = choice) {
		const grantId = extending;
		if (!grantId || !brain || busy) return;
		busy = true;
		failure = '';
		void brain.enableNotifications();
		try {
			await brain.extend(grantId, minutes);
			extending = null;
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			busy = false;
		}
	}

	/** Answer Brain's request directly from its row. */
	async function answerRequest(grantId: string, minutes: BrainGrantMinutes | null) {
		if (!brain || busy) return;
		busy = true;
		failure = '';
		try {
			if (minutes === null) await brain.dismissTimeRequest(grantId);
			else {
				void brain.enableNotifications();
				await brain.extend(grantId, minutes);
			}
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			busy = false;
		}
	}
	let busy = $state(false);
	let failure = $state('');
	const grants = $derived(activity.groups.filter((group) => group.grant));

	/** Grant state under the group: time left and the container user. */
	function footerOf(group: BrainActivityGroup): string {
		if (!group.grant) return 'Grant ended. Its commands stay visible.';
		return `${formatRemaining(group.grant.expiresAt, brain?.now ?? Date.now())} left · as ${group.grant.user}`;
	}

	/** Scroll to the group that the Brain strip asked for. */
	function scrollWhenFocused(grantId: string): Attachment<HTMLElement> {
		return (node) => {
			if (brain?.focusRequest?.grantId !== grantId) return;
			const frame = requestAnimationFrame(() =>
				node.scrollIntoView({ behavior: 'smooth', block: 'start' })
			);
			return () => cancelAnimationFrame(frame);
		};
	}

	async function confirmRevoke() {
		const grant = revoking?.grant;
		if (!grant || !brain || busy) return;
		busy = true;
		failure = '';
		try {
			await brain.revoke(grant.id);
			revoking = null;
		} catch (cause) {
			failure = errorMessage(cause);
		} finally {
			busy = false;
		}
	}
</script>

<MNavBar title="Brain" />

<div data-testid="brain-tab">
	{#if !brain?.status}
		<p class="px-8 py-8 text-center text-[15px] text-m-dim">Reading Brain status…</p>
	{:else if !brain.status.enabled}
		<p class="px-8 py-8 text-center text-[15px] text-m-dim">
			Brain shell access is disabled. Start the dashboard with --brain to enable it.
		</p>
	{:else}
		<div class="px-4 pt-4">
			<BrainToolHistory
				status={brain.status}
				mobileLinks
				onOpen={(id) => brain.openTab(id)}
				onStop={(id) => brain.stop(id)}
			/>
		</div>
		{#if grants.length}<h2 class="px-4 pt-3 pb-2 text-sm font-semibold text-m-dim">
				Manage access
			</h2>{/if}
		{#each grants as group (group.grantId)}
			<div
				{@attach scrollWhenFocused(group.grantId)}
				class="scroll-mt-4"
				data-brain-group={group.containerName}
			>
				<MGroup title={group.containerName} footer={footerOf(group)}>
					{#if group.grant && isEndingSoon(group.grant, brain.now)}
						<MRow
							title={`Access ends in ${formatCountdown(group.grant.expiresAt, brain.now)}`}
							subtitle={group.running
								? `${group.running} running ${group.running === 1 ? 'command stops' : 'commands stop'} at ${clockTime(group.grant.expiresAt)}`
								: `Brain loses access at ${clockTime(group.grant.expiresAt)}`}
							tone="bg-m-warn/15 text-m-warn"
							testid="brain-ending"
						>
							{#snippet icon()}<Clock size={16} aria-hidden="true" />{/snippet}
						</MRow>
					{/if}
					{#if group.grant?.timeRequest}
						{@const grant = group.grant}
						{@const request = group.grant.timeRequest}
						<div class="grid gap-3 bg-m-brain/10 px-4 py-3" data-testid="brain-time-request">
							<p class="flex items-center gap-2 text-[17px] font-semibold text-m-brain">
								<BrainCircuit size={18} aria-hidden="true" />Brain asks for {durationLabel(
									request.minutes
								)} more
							</p>
							<p class="text-[15px] leading-snug [overflow-wrap:anywhere]">{request.reason}</p>
							<div class="grid grid-cols-2 gap-2">
								<MButton
									disabled={busy}
									onclick={() => void answerRequest(grant.id, request.minutes)}
									>Extend {durationLabel(request.minutes)}</MButton
								>
								<MButton
									tone="plain"
									disabled={busy}
									onclick={() => void answerRequest(grant.id, null)}>Not now</MButton
								>
							</div>
						</div>
					{/if}
					{#if group.grant}
						{@const grant = group.grant}
						<MRow
							title="Extend access"
							subtitle={`Ends ${clockTime(grant.expiresAt)}`}
							onclick={() => openExtend(grant.id)}
							chevron
							tone="bg-m-frost text-m-on-frost"
							testid="brain-extend"
						>
							{#snippet icon()}<ClockPlus size={16} aria-hidden="true" />{/snippet}
						</MRow>
					{/if}
					{#if group.grant}
						<MRow title="Revoke access" danger onclick={() => (revoking = group)} />
					{/if}
				</MGroup>
			</div>
		{/each}
	{/if}
</div>

<MSheet
	open={extendGrant !== null}
	title="Extend access"
	onClose={() => (extending = null)}
	closeDisabled={busy}
	testid="brain-extend-sheet"
>
	{#if extendGrant}
		<p class="px-8 pb-4 text-[15px] leading-snug text-m-dim">
			{extendGrant.containerName} · as {extendGrant.user}. Access ends at {clockTime(
				extendGrant.expiresAt
			)}.
		</p>
		<MGroup>
			{#each BRAIN_GRANT_MINUTES as minutes (minutes)}
				<MRow
					title={`${durationLabel(minutes)} more`}
					subtitle={`Until ${clockTime(Date.parse(extendGrant.expiresAt) + minutes * 60_000)}${extendGrant.timeRequest?.minutes === minutes ? ' · Brain asked for this' : ''}`}
					onclick={() => (choice = minutes)}
					testid="brain-extend-choice"
				>
					{#snippet trailing()}
						{#if choice === minutes}<Check
								size={20}
								class="shrink-0 text-m-frost"
								aria-label="Selected"
							/>{/if}
					{/snippet}
				</MRow>
			{/each}
		</MGroup>
		{#if failure}<p role="alert" class="px-8 pb-3 text-[15px] text-m-stop">{failure}</p>{/if}
		<div class="grid gap-2 px-4 pb-2">
			<MButton disabled={busy} onclick={() => void confirmExtend()} testid="brain-extend-confirm"
				>Extend by {durationLabel(choice)}</MButton
			>
			<MButton tone="plain" disabled={busy} onclick={() => (extending = null)}>Cancel</MButton>
		</div>
		<p class="px-8 pt-2 pb-4 text-[13px] leading-snug text-m-dim">
			Keeps the same container run, user and reach. Running commands continue.
		</p>
	{/if}
</MSheet>

<MSheet open={revoking !== null} title="Revoke" onClose={() => (revoking = null)}>
	<MConfirm
		title={`Revoke Brain access to ${revoking?.containerName ?? 'this container'}?`}
		body="Brain can no longer run commands in this container. Its running commands stop."
		action="Revoke access"
		keeps={['The container and its files', 'The command history in this list']}
		{busy}
		error={failure}
		onConfirm={() => void confirmRevoke()}
		onCancel={() => (revoking = null)}
	/>
</MSheet>

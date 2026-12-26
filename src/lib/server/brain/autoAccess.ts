/**
 * Automatic access. The operator authorizes one container for a bounded time; until then Brain
 * opens and closes its own grants to that container without an operator prompt. The operator
 * still decides which containers qualify, for how long, and which reach is accepted. Brain
 * cannot add a container, widen the reach or move the end of an authorization.
 *
 * An authorization binds to one container ID. A restart keeps the ID, so Brain can open a new
 * grant for the new run. A rebuild creates a new container, so the authorization ends.
 * Every self-grant inspects the container again: new dangerous reach since the review blocks
 * the authorization until the operator reviews it again.
 *
 * Authorizations persist in a private JSON file, so they survive a DevHarbour restart. Grants
 * stay process-local, as before.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
	BRAIN_AUTO_ACCESS_HOURS,
	BRAIN_GRANT_MINUTES,
	type BrainAutoAccessHours,
	type BrainAutoAccessView,
	type BrainGrantMinutes
} from '../../brainTypes.js';
import {
	BrainAccessError,
	createGrant,
	liveGrant,
	pruneExpiredGrants,
	revokeGrant,
	type BrainGrantTarget
} from './access.js';
import { analyzeExposure } from './exposure.js';
import type { BrainAutoAccess, BrainGrant } from './state.js';
import { brainDocker, brainState, recordAudit } from './state.js';

export const MAX_AUTO_ACCESS = 16;
const FILE_VERSION = 1;

/** Path of the private authorization file, or undefined to keep authorizations in memory. */
function autoAccessFile(): string | undefined {
	const configured = process.env.BRAIN_AUTO_ACCESS_FILE;
	if (configured !== undefined) return configured || undefined;
	return existsSync('/data') ? '/data/brain-auto-access.json' : undefined;
}

/** Read the authorization file once per process. A damaged file is reported, never trusted. */
function ensureLoaded(): void {
	if (brainState.autoAccessLoaded) return;
	brainState.autoAccessLoaded = true;
	const file = autoAccessFile();
	if (!file || !existsSync(file)) return;
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
			version?: number;
			entries?: BrainAutoAccess[];
		};
		if (parsed.version !== FILE_VERSION || !Array.isArray(parsed.entries)) throw new Error();
		for (const entry of parsed.entries)
			if (validEntry(entry)) brainState.autoAccess.set(entry.id, entry);
	} catch {
		console.error('[brain] ignored an unreadable automatic access file');
	}
}

/** Accept only complete entries, so a hand-edited file cannot create partial access. */
function validEntry(entry: BrainAutoAccess): boolean {
	return (
		Boolean(entry) &&
		typeof entry.id === 'string' &&
		/^a_[A-Za-z0-9_-]{16}$/.test(entry.id) &&
		typeof entry.createdAt === 'number' &&
		typeof entry.expiresAt === 'number' &&
		entry.expiresAt - entry.createdAt <= Math.max(...BRAIN_AUTO_ACCESS_HOURS) * 3_600_000 &&
		typeof entry.target?.containerId === 'string' &&
		/^[a-f0-9]{64}$/.test(entry.target.containerId) &&
		typeof entry.target.user === 'string' &&
		Array.isArray(entry.target.exposure)
	);
}

/** Write every authorization atomically, readable only by the dashboard user. */
function persist(): void {
	const file = autoAccessFile();
	if (!file) return;
	const entries = [...brainState.autoAccess.values()];
	try {
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		const temporary = `${file}.${process.pid}.tmp`;
		writeFileSync(temporary, JSON.stringify({ version: FILE_VERSION, entries }, null, 2), {
			mode: 0o600
		});
		renameSync(temporary, file);
	} catch (cause) {
		console.error('[brain] cannot save automatic access', cause);
	}
}

/** All authorizations that still apply. Expired ones end with their grants. */
export function autoAccessEntries(now = Date.now()): BrainAutoAccess[] {
	ensureLoaded();
	pruneAutoAccess(now);
	return [...brainState.autoAccess.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** End authorizations whose time has passed, and the grants that Brain opened with them. */
export function pruneAutoAccess(now = Date.now()): void {
	ensureLoaded();
	let changed = false;
	for (const entry of [...brainState.autoAccess.values()])
		if (entry.expiresAt <= now) {
			endEntry(entry, 'Automatic access expired', now);
			changed = true;
		}
	if (changed) persist();
}

/** Remove one authorization and revoke the grants that Brain opened with it. */
function endEntry(entry: BrainAutoAccess, reason: string, now: number): void {
	brainState.autoAccess.delete(entry.id);
	for (const grant of [...brainState.grants.values()])
		if (grant.autoAccessId === entry.id) revokeGrant(grant.id, reason, now);
	recordAudit(
		{ tool: 'auto_access_end', target: entry.target.containerName, detail: reason, outcome: 'ok' },
		now
	);
}

/**
 * Authorize automatic access for one reviewed container. A new review of the same container
 * replaces its authorization, which also clears a block.
 */
export function authorizeAutoAccess(
	target: BrainGrantTarget,
	hours: BrainAutoAccessHours,
	now = Date.now()
): BrainAutoAccess {
	ensureLoaded();
	pruneAutoAccess(now);
	if (!BRAIN_AUTO_ACCESS_HOURS.includes(hours))
		throw new BrainAccessError(`Choose ${BRAIN_AUTO_ACCESS_HOURS.join(', ')} hours`, 400);
	if (target.kind === 'browser')
		throw new BrainAccessError('Automatic access is available for containers only.', 400);
	const previous = [...brainState.autoAccess.values()].find(
		(entry) => entry.target.containerId === target.containerId
	);
	if (!previous && brainState.autoAccess.size >= MAX_AUTO_ACCESS)
		throw new BrainAccessError(
			`At most ${MAX_AUTO_ACCESS} containers can have automatic access at once`,
			409
		);
	// Each grant binds to the run that is current when Brain opens it, not to the reviewed run.
	const reviewed: BrainAutoAccess['target'] = { ...target };
	delete (reviewed as Partial<BrainGrantTarget>).startedAt;
	const entry: BrainAutoAccess = {
		id: previous?.id ?? `a_${randomBytes(12).toString('base64url')}`,
		target: reviewed,
		createdAt: now,
		expiresAt: now + hours * 3_600_000
	};
	brainState.autoAccess.set(entry.id, entry);
	// An existing self-grant keeps its run, but it must not outlive the new end.
	for (const grant of brainState.grants.values())
		if (grant.autoAccessId === entry.id)
			grant.expiresAt = Math.min(grant.expiresAt, entry.expiresAt);
	persist();
	recordAudit(
		{
			tool: 'auto_access',
			target: entry.target.containerName,
			detail: `as ${entry.target.user} for ${hours} hours`,
			outcome: 'ok'
		},
		now
	);
	return entry;
}

/** End one authorization for the operator. Grants that Brain opened with it end too. */
export function revokeAutoAccess(id: string, reason: string, now = Date.now()): boolean {
	ensureLoaded();
	const entry = brainState.autoAccess.get(id);
	if (!entry) return false;
	endEntry(entry, reason, now);
	persist();
	return true;
}

/** End every authorization, for the operator's stop-all action. */
export function revokeAllAutoAccess(reason: string, now = Date.now()): number {
	ensureLoaded();
	const entries = [...brainState.autoAccess.values()];
	for (const entry of entries) endEntry(entry, reason, now);
	if (entries.length) persist();
	return entries.length;
}

/** Mark an authorization blocked until the operator reviews the container again. */
function block(entry: BrainAutoAccess, reason: string, now: number): never {
	if (entry.blocked !== reason) {
		entry.blocked = reason;
		persist();
		recordAudit(
			{
				tool: 'auto_access_block',
				target: entry.target.containerName,
				detail: reason,
				outcome: 'denied'
			},
			now
		);
	}
	throw new BrainAccessError(`${reason} Ask the operator to review the container again.`, 403);
}

/**
 * Open, or return, Brain's grant to an authorized container. The container must run, keep
 * its ID, and reach nothing dangerous that the operator did not accept. The grant ends no
 * later than the authorization.
 */
export async function acquireAutoAccess(
	id: string,
	minutes: BrainGrantMinutes,
	now = Date.now()
): Promise<BrainGrant> {
	if (!BRAIN_GRANT_MINUTES.includes(minutes))
		throw new BrainAccessError(`minutes must be one of ${BRAIN_GRANT_MINUTES.join(', ')}`, 400);
	pruneAutoAccess(now);
	pruneExpiredGrants(now);
	const entry = brainState.autoAccess.get(id);
	if (!entry) throw new BrainAccessError('Unknown or expired access_id. Call list_targets.', 404);
	if (entry.blocked) block(entry, entry.blocked, now);
	let info;
	try {
		info = await brainDocker().getContainer(entry.target.containerId).inspect();
	} catch (cause) {
		if ((cause as { statusCode?: number })?.statusCode !== 404)
			throw new BrainAccessError('Docker cannot inspect the container now. Try again.', 503);
		endEntry(entry, 'The container was removed or rebuilt', now);
		persist();
		throw new BrainAccessError(
			'Automatic access ended: the container was removed or rebuilt. Ask the operator to authorize the new container.',
			410
		);
	}
	if (info.Id !== entry.target.containerId)
		block(entry, 'The container ID changed since the review.', now);
	if (!info.State?.Running)
		throw new BrainAccessError(
			'The container is not running. Ask the operator to start it; automatic access does not start containers.',
			409
		);
	const exposure = analyzeExposure(info, entry.target.user);
	const accepted = new Set(
		entry.target.exposure.filter((item) => item.level === 'danger').map((item) => item.message)
	);
	const added = exposure.filter((item) => item.level === 'danger' && !accepted.has(item.message));
	if (added.length)
		block(
			entry,
			`The container reaches more than the operator accepted: ${added[0].message}.`,
			now
		);

	const existing = [...brainState.grants.values()].find(
		(grant) => grant.containerId === entry.target.containerId
	);
	if (existing) {
		const grant = await liveGrant(existing.id, now).catch(() => undefined);
		if (grant) {
			if (grant.artifactAgent === 'Brimi')
				throw new BrainAccessError('Another agent uses this container. Try again later.', 409);
			return grant;
		}
	}
	const grant = createGrant(
		{ ...entry.target, startedAt: info.State.StartedAt, exposure },
		minutes,
		now,
		{ notAfter: entry.expiresAt, autoAccessId: entry.id }
	);
	entry.lastAcquiredAt = now;
	persist();
	return grant;
}

/**
 * Renew a self-grant without an operator prompt, within its authorization. Returns false when
 * the grant is not automatic or already ends with its authorization.
 */
export function renewAutoGrant(grant: BrainGrant, minutes: BrainGrantMinutes, now = Date.now()) {
	if (!grant.autoAccessId) return false;
	pruneAutoAccess(now);
	const entry = brainState.autoAccess.get(grant.autoAccessId);
	if (!entry || entry.blocked) return false;
	const end = Math.min(grant.expiresAt + minutes * 60_000, entry.expiresAt);
	if (end <= grant.expiresAt) return false;
	grant.expiresAt = end;
	grant.timeRequest = undefined;
	recordAudit(
		{
			tool: 'auto_extend',
			target: grant.containerName,
			grantId: grant.id,
			detail: `ends ${new Date(end).toISOString()}, within automatic access`,
			outcome: 'ok'
		},
		now
	);
	return true;
}

/** The authorization behind a grant, for tool results. */
export function autoAccessOf(grant: BrainGrant): BrainAutoAccess | undefined {
	return grant.autoAccessId ? brainState.autoAccess.get(grant.autoAccessId) : undefined;
}

/** Operator view of one authorization. */
export function autoAccessView(entry: BrainAutoAccess): BrainAutoAccessView {
	const grant = [...brainState.grants.values()].find(
		(candidate) => candidate.autoAccessId === entry.id
	);
	const { target } = entry;
	return {
		id: entry.id,
		containerId: target.containerId.slice(0, 12),
		containerName: target.containerName,
		kind: target.kind,
		user: target.user,
		workdir: target.workdir,
		composeProject: target.composeProject,
		composeService: target.composeService,
		localFolder: target.localFolder,
		exposure: target.exposure,
		createdAt: new Date(entry.createdAt).toISOString(),
		expiresAt: new Date(entry.expiresAt).toISOString(),
		...(grant ? { grantId: grant.id } : {}),
		...(entry.lastAcquiredAt
			? { lastAcquiredAt: new Date(entry.lastAcquiredAt).toISOString() }
			: {}),
		...(entry.blocked ? { blocked: entry.blocked } : {})
	};
}

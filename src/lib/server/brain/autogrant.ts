/**
 * Autogrant: AI agents grant themselves access when the operator turned the global
 * `brain-autogrant` setting on.
 *
 * With Autogrant on, `list_targets` lists every running container that DevHarbour can grant,
 * and `acquire_access` opens a grant to one of them, or to the DevHarbour browser, with the
 * same inspection, user and workdir as a manual grant. Each automatic grant is marked, has the
 * usual time limit and ends when its container stops, restarts or is rebuilt. Turning
 * Autogrant off ends every automatic grant; manual grants are not affected.
 *
 * Autogrant never covers the DevHarbour container itself, so an agent cannot change its own
 * access controls through a shell.
 *
 * The SvelteKit server registers the inspection and browser handlers at startup, because they
 * need modules that the MCP listener bundle cannot import. This module has relative imports
 * only.
 */
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { BrainGrantMinutes } from '../../brainTypes.js';
import {
	BrainAccessError,
	createGrant,
	liveGrant,
	pruneAutomaticGrants,
	type BrainGrantTarget
} from './access.js';
import type { BrainGrant } from './state.js';
import { brainDocker, brainState, recordAudit } from './state.js';

/** The `acquire_access` target that opens a DevHarbour browser. */
export const AUTOGRANT_BROWSER = 'browser';

/** Handlers that only the SvelteKit server can provide. */
export interface AutograntHandlers {
	/** Inspect one running container exactly like a manual grant preview. */
	inspect(containerId: string): Promise<BrainGrantTarget>;
	/** Open a DevHarbour browser grant marked as automatic. */
	openBrowser(minutes: BrainGrantMinutes): Promise<BrainGrant>;
}

/** A running container that an agent can open with `acquire_access`. */
export interface AutograntCandidate {
	id: string;
	name: string;
	kind: 'devcontainer' | 'service';
	workspace?: string;
	composeProject?: string;
	composeService?: string;
}

const REGISTRY = Symbol.for('devharbour.brain.autograntHandlers');
const registry = ((globalThis as Record<symbol, unknown>)[REGISTRY] ??= {}) as {
	handlers?: AutograntHandlers;
};

/** Called once by the SvelteKit server at startup. */
export function registerAutograntHandlers(handlers: AutograntHandlers): void {
	registry.handlers = handlers;
}

/** Container IDs of this process, from the Docker mounts in mountinfo. Empty outside Docker. */
function ownContainerIds(): Set<string> {
	try {
		const text = readFileSync('/proc/self/mountinfo', 'utf8');
		return new Set([...text.matchAll(/\/containers\/([0-9a-f]{64})\//g)].map((match) => match[1]));
	} catch {
		return new Set();
	}
}

/**
 * True when the container runs DevHarbour itself: its ID appears in this process's mounts,
 * the hostname is its ID prefix, or it carries the labels of a managed DevHarbour instance.
 */
export function isDevHarbourContainer(
	info: { Id: string; Labels?: Record<string, string> },
	self = hostname()
): boolean {
	const labels = info.Labels ?? {};
	if (labels['devharbour.config-owner'] || labels['devharbour.app-bundle']) return true;
	if (self.length >= 12 && info.Id.startsWith(self)) return true;
	return ownContainerIds().has(info.Id);
}

/** Running containers that Autogrant covers, without the ones already granted. */
export async function autograntCandidates(): Promise<AutograntCandidate[]> {
	const held = new Set([...brainState.grants.values()].map((grant) => grant.containerId));
	const containers = await brainDocker().listContainers({ all: false });
	return containers
		.filter((info) => !held.has(info.Id) && !isDevHarbourContainer(info))
		.filter((info) => {
			const role = info.Labels?.['devharbour.artifact.role'];
			return !role || role === 'draft';
		})
		.map((info) => {
			const labels = info.Labels ?? {};
			const workspace = labels['devcontainer.local_folder'] || undefined;
			return {
				id: info.Id.slice(0, 12),
				name: (info.Names?.[0] ?? info.Id).replace(/^\//, ''),
				kind:
					workspace || labels['devcontainer.config_file']
						? ('devcontainer' as const)
						: ('service' as const),
				...(workspace ? { workspace } : {}),
				...(labels['com.docker.compose.project']
					? { composeProject: labels['com.docker.compose.project'] }
					: {}),
				...(labels['com.docker.compose.service']
					? { composeService: labels['com.docker.compose.service'] }
					: {})
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** Find one running container by its exact name or an ID prefix of at least 12 characters. */
async function findContainer(
	ref: string
): Promise<{ Id: string; name: string; Labels?: Record<string, string> }> {
	const wanted = ref.replace(/^\//, '');
	const containers = await brainDocker().listContainers({ all: false });
	const matches = containers.filter(
		(info) =>
			info.Names?.some((name) => name.replace(/^\//, '') === wanted) ||
			(/^[0-9a-f]{12,64}$/.test(wanted) && info.Id.startsWith(wanted))
	);
	if (matches.length !== 1)
		throw new BrainAccessError(
			matches.length
				? 'More than one container matches. Use the id from available in list_targets.'
				: 'No running container has this name or ID. Call list_targets.',
			404
		);
	return {
		Id: matches[0].Id,
		name: (matches[0].Names?.[0] ?? matches[0].Id).replace(/^\//, ''),
		Labels: matches[0].Labels
	};
}

/**
 * Run a SvelteKit handler. Its errors come from the other bundle, so `instanceof` fails in the
 * MCP listener: an error with an HTTP status becomes a local access error with its message.
 */
async function fromHandler<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (cause) {
		const status = (cause as { status?: unknown })?.status;
		if (cause instanceof Error && typeof status === 'number' && status >= 400 && status < 600)
			throw new BrainAccessError(cause.message, status);
		throw cause;
	}
}

/**
 * Open an automatic grant to a container or to the DevHarbour browser. An existing live grant
 * to the same target is returned instead of a second grant.
 */
export async function acquireAccess(
	ref: string,
	minutes: BrainGrantMinutes,
	now = Date.now()
): Promise<BrainGrant> {
	if (!pruneAutomaticGrants(now))
		throw new BrainAccessError(
			'Autogrant is off. Ask the operator to grant access, or to turn on Autogrant in DevHarbour Settings.',
			403
		);
	const handlers = registry.handlers;
	if (!handlers)
		throw new BrainAccessError('DevHarbour is still starting. Try again in a moment.', 503);
	if (ref === AUTOGRANT_BROWSER) {
		const browser = [...brainState.grants.values()].find((grant) => grant.kind === 'browser');
		if (browser) return browser;
		return fromHandler(() => handlers.openBrowser(minutes));
	}
	const container = await findContainer(ref);
	if (isDevHarbourContainer(container))
		throw new BrainAccessError(
			'Autogrant does not cover the DevHarbour container itself. Ask the operator for a manual grant.',
			403
		);
	const held = [...brainState.grants.values()].find((grant) => grant.containerId === container.Id);
	if (held) {
		try {
			return await liveGrant(held.id, now);
		} catch {
			// The held grant ended with its container run; open a new one below.
		}
	}
	const target = await fromHandler(() => handlers.inspect(container.Id));
	return createGrant(target, minutes, now, true);
}

/**
 * Extend an automatic grant at once while Autogrant is on. Returns false for a manual grant,
 * which keeps the request flow for the operator.
 */
export function extendAutomaticGrant(
	grant: BrainGrant,
	minutes: BrainGrantMinutes,
	now = Date.now()
): boolean {
	if (!grant.automatic || !pruneAutomaticGrants(now)) return false;
	grant.expiresAt = Math.max(grant.expiresAt, now) + minutes * 60_000;
	delete grant.timeRequest;
	recordAudit(
		{
			tool: 'auto_extend',
			target: grant.containerName,
			grantId: grant.id,
			detail: `by ${minutes} minutes, ends ${new Date(grant.expiresAt).toISOString()}`,
			outcome: 'ok'
		},
		now
	);
	return true;
}

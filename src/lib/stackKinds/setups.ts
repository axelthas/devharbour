/**
 * Run setups: named service sets that a repository declares in `x-devharbour.setups`. The active
 * setup decides which services a complete run contains, so results count only those services.
 * Pure functions; the server and the browser use the same rules.
 */
import type { KindSetup } from './types.js';

export type SetupSource = 'selected' | 'inferred' | 'default';

/** The setup that a stack is judged against, with resolved service names. */
export interface ActiveSetup {
	id: string;
	label: string;
	source: SetupSource;
	/** Declared services plus their transitive dependencies, in config order */
	services: string[];
}

/** How one service counts under the active setup. */
export type SetupState = 'ok' | 'missing' | 'extra' | 'outside';

/**
 * Resolve the services of one setup against the Compose services. Unknown names are dropped,
 * as for actions: a profile can disable a declared service. Dependencies are added, because
 * Compose starts them with the setup.
 */
export function setupServices(
	setup: KindSetup,
	services: string[],
	dependencies: Record<string, string[]> = {}
): string[] {
	const base =
		setup.services === 'all' ? services : services.filter((name) => setup.services.includes(name));
	const included = new Set(base.filter((name) => !(setup.exclude ?? []).includes(name)));
	const queue = [...included];
	while (queue.length) {
		const name = queue.pop()!;
		for (const dependency of dependencies[name] ?? []) {
			if (!included.has(dependency) && services.includes(dependency)) {
				included.add(dependency);
				queue.push(dependency);
			}
		}
	}
	return services.filter((name) => included.has(name));
}

/** Same members, any order. */
function sameSet(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((item) => b.includes(item));
}

/**
 * Find the active setup. A stored selection wins. Otherwise only an exact match of the running
 * services is inferred, so a stopped service never turns the run into a smaller setup. Without
 * a match the default applies. Returns undefined when the kind declares no setups.
 */
export function resolveActiveSetup(input: {
	setups?: KindSetup[];
	defaultSetup?: string;
	services: string[];
	dependencies?: Record<string, string[]>;
	running: string[];
	selected?: string;
}): ActiveSetup | undefined {
	const setups = input.setups ?? [];
	if (!setups.length) return undefined;
	const resolve = (setup: KindSetup, source: SetupSource): ActiveSetup => ({
		id: setup.id,
		label: setup.label,
		source,
		services: setupServices(setup, input.services, input.dependencies)
	});
	const selected = setups.find((setup) => setup.id === input.selected);
	if (selected) return resolve(selected, 'selected');
	const running = input.services.filter((name) => input.running.includes(name));
	if (running.length) {
		const exact = setups.find((setup) =>
			sameSet(setupServices(setup, input.services, input.dependencies), running)
		);
		if (exact) return resolve(exact, 'inferred');
	}
	const fallback = setups.find((setup) => setup.id === input.defaultSetup) ?? setups[0];
	return resolve(fallback, 'default');
}

/** ok: in setup, running · missing: in setup, not running · extra: running outside · outside. */
export function setupState(service: string, setup: ActiveSetup, running: string[]): SetupState {
	const expected = setup.services.includes(service);
	const up = running.includes(service);
	if (expected) return up ? 'ok' : 'missing';
	return up ? 'extra' : 'outside';
}

/**
 * Split action targets into the services that count and the services that are skipped. A
 * service counts when the setup contains it or when it runs. Without a setup, all count.
 */
export function setupTargets(
	services: string[],
	setup: ActiveSetup | undefined,
	running: string[]
): { counted: string[]; skipped: string[] } {
	if (!setup) return { counted: services, skipped: [] };
	const counted = services.filter((name) => setupState(name, setup, running) !== 'outside');
	return { counted, skipped: services.filter((name) => !counted.includes(name)) };
}

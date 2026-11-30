/**
 * The selected run setup per Compose project, and the active setup of a live stack. The choice
 * persists in the DevHarbour data volume, so a restart keeps the setup that Start used.
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { resolveActiveSetup, type ActiveSetup } from '../stackKinds/setups.js';
import type { KindDescriptor } from '../stackKinds/types.js';
import type { ListedContainer } from './composeSandbox.js';

const PROJECT = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const SETUP = /^[a-z0-9][a-z0-9-]{0,63}$/;
const g = globalThis as typeof globalThis & { __composeSetups?: Map<string, string> };

/** The state file; without a data volume the choice lives in process memory only. */
function stateFile(): string | undefined {
	if (process.env.COMPOSE_SETUP_STATE_FILE) return process.env.COMPOSE_SETUP_STATE_FILE;
	return existsSync('/data') ? '/data/compose-setups.json' : undefined;
}

/** Load the stored choices once per process. A damaged file means no stored choice. */
function choices(): Map<string, string> {
	if (g.__composeSetups) return g.__composeSetups;
	const loaded = new Map<string, string>();
	const file = stateFile();
	try {
		const value = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
		for (const [project, setup] of Object.entries(value ?? {}))
			if (PROJECT.test(project) && typeof setup === 'string' && SETUP.test(setup))
				loaded.set(project, setup);
	} catch {
		// A missing or unreadable file starts empty.
	}
	return (g.__composeSetups = loaded);
}

/** The setup that Start last used for a project, if any. */
export function selectedSetup(project: string): string | undefined {
	return choices().get(project);
}

/** Store or clear the setup of a project. Write a temporary file first, then rename it. */
export async function rememberSetup(project: string, setup: string | null): Promise<void> {
	if (!PROJECT.test(project) || (setup !== null && !SETUP.test(setup))) return;
	const map = choices();
	if (setup === null) map.delete(project);
	else map.set(project, setup);
	const file = stateFile();
	if (!file) return;
	await mkdir(dirname(file), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, JSON.stringify(Object.fromEntries(map), null, 2), { mode: 0o600 });
	await rename(temporary, file);
}

/** Services with a running container; one-off containers do not count. */
export function runningServices(containers: ListedContainer[]): string[] {
	return [
		...new Set(
			containers
				.filter(
					(item) =>
						item.State === 'running' &&
						item.Labels?.['com.docker.compose.oneoff']?.toLowerCase() !== 'true'
				)
				.map((item) => item.Labels?.['com.docker.compose.service'] ?? '')
				.filter(Boolean)
		)
	];
}

/** Resolve the active setup of one project from its kind, its services, and live containers. */
export function stackSetup(
	project: string,
	source: { kind: KindDescriptor; services: string[]; dependencies?: Record<string, string[]> },
	containers: ListedContainer[]
): ActiveSetup | undefined {
	return resolveActiveSetup({
		setups: source.kind.setups,
		defaultSetup: source.kind.defaultSetup,
		services: source.services,
		dependencies: source.dependencies,
		running: runningServices(containers),
		selected: selectedSetup(project)
	});
}

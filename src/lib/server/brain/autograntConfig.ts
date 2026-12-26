/**
 * The global Autogrant setting.
 *
 * When `brain-autogrant` is true in the managed configuration, AI agents on the Brain MCP
 * endpoint can grant themselves access to containers and to a DevHarbour browser. The value is
 * read from the configuration file on every check, so a change in Settings applies at once.
 * `BRAIN_AUTOGRANT=1` turns it on for a direct deployment without a managed configuration.
 *
 * This module has relative imports only: the SvelteKit routes and the MCP listener use it.
 */
import { readFileSync } from 'node:fs';

/** The setting key in the managed configuration. */
export const AUTOGRANT_SETTING = 'brain-autogrant';

/** True when AI agents may grant themselves access. Unreadable configuration means off. */
export function autograntEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.BRAIN_AUTOGRANT === '1') return true;
	const path = env.DEVHARBOUR_CONFIG;
	if (!path?.startsWith('/')) return false;
	try {
		const config = JSON.parse(readFileSync(path, 'utf8'));
		return config?.schemaVersion === 1 && config?.settings?.[AUTOGRANT_SETTING] === true;
	} catch {
		return false;
	}
}

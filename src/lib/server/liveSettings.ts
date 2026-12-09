/**
 * Settings with the Live apply policy: DevHarbour applies them without recreation.
 *
 * The container environment keeps the values of its creation. A live value therefore
 * goes into the running process, and a restarted process reads it again from the
 * managed configuration. The Docker restart policy is changed on the container itself.
 */
import { readFileSync } from 'node:fs';
import docker from './docker';
import type { ManagedConfig } from '../settings/types';

/** Live settings that the server reads from its environment at request time. */
const ENVIRONMENT: Record<string, string> = {
	'host-name': 'HOST_HOSTNAME',
	'vscode-ssh-host': 'VSCODE_SSH_HOST'
};
let loaded = false;

/** Copy the live environment settings of a configuration into this process. */
function useEnvironmentSettings(config: ManagedConfig, keys: string[]): void {
	for (const key of keys) {
		const variable = ENVIRONMENT[key];
		if (!variable) continue;
		const value = config.settings[key];
		if (typeof value === 'string' && value) process.env[variable] = value;
		else if (key === 'vscode-ssh-host') process.env[variable] = '';
	}
}

/**
 * Read the live settings once after a process start.
 * A direct deployment or an unreadable configuration keeps the container environment.
 */
export function loadLiveSettings(): void {
	if (loaded) return;
	loaded = true;
	const path = process.env.DEVHARBOUR_CONFIG;
	if (!path || !path.startsWith('/')) return;
	try {
		const config = JSON.parse(readFileSync(path, 'utf8')) as ManagedConfig;
		if (config && typeof config.settings === 'object')
			useEnvironmentSettings(
				config,
				Object.keys(ENVIRONMENT).filter((key) => key in config.settings)
			);
	} catch {
		/* Keep the container environment. */
	}
}

/** Apply the changed live settings of a saved configuration to the running instance. */
export async function applyLiveSettings(config: ManagedConfig, keys: string[]): Promise<void> {
	useEnvironmentSettings(config, keys);
	if (keys.includes('restartPolicy'))
		await docker
			.getContainer(config.instanceName)
			.update({ RestartPolicy: { Name: config.restartPolicy, MaximumRetryCount: 0 } });
}

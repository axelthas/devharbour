/**
 * Defaults of settings that depend on the access mode.
 *
 * The CLI applies the same rule in `mode_defaults` of scripts/devharbour.py. Keep the two
 * in step: the Settings page must show the value that the CLI uses.
 */
import type { SettingDefinition, SettingValue } from './types';

/** Return the names of the settings that are on by default for these draft settings. */
export function modeDefaults(settings: Record<string, SettingValue | undefined>): string[] {
	if (settings['tailscale-socket']) return ['tailscale-allow-wildcard-bindings'];
	const local =
		(settings['bind-address'] ?? '127.0.0.1') === '127.0.0.1' &&
		!settings.origin &&
		!settings.gateway &&
		!settings['gateway-host'];
	if (!local) return [];
	// Local app viewing allows services on all interfaces unless it is off.
	return settings['local-service-dock'] === false
		? ['local-service-dock']
		: ['local-service-dock', 'local-allow-wildcard-bindings'];
}

/** Return the definition with the default that applies in the access mode of the draft. */
export function withModeDefault(
	name: string,
	definition: SettingDefinition,
	settings: Record<string, SettingValue | undefined>
): SettingDefinition {
	return modeDefaults(settings).includes(name) ? { ...definition, default: true } : definition;
}

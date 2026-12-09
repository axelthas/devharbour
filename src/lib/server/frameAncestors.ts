/**
 * The origins that may frame an app that DevHarbour shows in its app area.
 *
 * OpenChamber refuses a frame unless its `OPENCHAMBER_FRAME_ANCESTORS` names the framing
 * page. The value depends on how the operator reaches DevHarbour, so DevHarbour derives
 * it at start and does not read it from an environment file.
 */

/** Variable that devcontainer.json reads through `${localEnv:...}`. */
export const FRAME_ANCESTORS_VARIABLE = 'DDASH_OPENCHAMBER_FRAME_ANCESTORS';

/**
 * Return the dashboard origins, separated by spaces. With `ORIGIN` (Tailscale or a reverse
 * proxy) that is the one origin. With local app viewing the operator can use `localhost`
 * or `127.0.0.1`, so both are named. Other deployments do not frame apps: the value is empty.
 */
export function dashboardFrameAncestors(env: NodeJS.ProcessEnv = process.env): string {
	if (env.ORIGIN) return env.ORIGIN;
	if (env.LOCAL_SERVICE_DOCK !== '1') return '';
	const port = env.PORT ?? '3000';
	return ['localhost', '127.0.0.1']
		.map((host) => `http://${port === '80' ? host : `${host}:${port}`}`)
		.join(' ');
}

/**
 * Put the value in the environment of this process. Devcontainer builds and tools that
 * DevHarbour starts inherit it. The derived value replaces a value from an env file.
 */
export function publishFrameAncestors(env: NodeJS.ProcessEnv = process.env): void {
	env[FRAME_ANCESTORS_VARIABLE] = dashboardFrameAncestors(env);
}

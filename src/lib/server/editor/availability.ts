/** Whether this deployment can give an editor session its own isolated origin. */

/** True with Tailscale service origins (HTTPS) or local app viewing (HTTP on loopback). */
export function editorAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
	return Boolean(env.TAILSCALE_SOCKET) || env.LOCAL_SERVICE_DOCK === '1';
}

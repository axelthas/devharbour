import { buildAttachedContainerUri } from './vscode';

/** Same saved alias used by the desktop SSH host field. */
export const ARTIFACT_SSH_HOST_KEY = 'devcontainer-dashboard-vscode-ssh-host';

/** Build the branch link with the same host precedence as the desktop launcher. */
export function artifactVscodeUri(
	runnerName: string,
	configuredHost: string,
	storedHost: string | null,
	browserHostname: string
) {
	const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(browserHostname);
	const effectiveHost = storedHost ?? (configuredHost || (loopback ? '' : browserHostname));
	return buildAttachedContainerUri(runnerName, effectiveHost, '/app');
}

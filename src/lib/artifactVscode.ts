import { buildAttachedContainerUri, buildHostFolderVscodeUri } from './vscode';

/** Same saved alias used by the desktop SSH host field. */
export const ARTIFACT_SSH_HOST_KEY = 'devcontainer-dashboard-vscode-ssh-host';

/** Match the desktop launcher fallback and preserve an explicitly blank SSH setting. */
function sshHost(configured: string, stored: string | null, hostname: string) {
	const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname);
	return stored ?? (configured || (loopback ? '' : hostname));
}

/** Build the branch link with the same host precedence as the desktop launcher. */
export function artifactVscodeUri(
	runnerName: string,
	configuredHost: string,
	storedHost: string | null,
	browserHostname: string
) {
	return buildAttachedContainerUri(
		runnerName,
		sshHost(configuredHost, storedHost, browserHostname),
		'/app'
	);
}

/** Open the same Git checkout on the Docker host without attaching to its container. */
export function artifactHostVscodeUri(
	path: string,
	configured: string,
	stored: string | null,
	hostname: string
) {
	if (!path.startsWith('/')) return '';
	return buildHostFolderVscodeUri(
		path.split('/').map(encodeURIComponent).join('/'),
		sshHost(configured, stored, hostname)
	);
}

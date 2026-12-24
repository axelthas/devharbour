/** The dashboard-owned launch URL is stable across installed versions and runner restarts. */
export function artifactLaunchPath(id: string): `/artifact-app/${string}/` {
	return `/artifact-app/${id}/`;
}

/** Use the same image for the manifest and the Apple touch icon. */
export function artifactLaunchIconPath(id: string) {
	return `${artifactLaunchPath(id)}icon.png`;
}

/** One install identity and navigation scope per installed artifact, never per runner. */
export function artifactLaunchManifest(id: string, name: string) {
	const path = artifactLaunchPath(id);
	return {
		id: path,
		start_url: path,
		scope: path,
		name,
		short_name: name,
		display: 'standalone',
		background_color: '#2e3440',
		theme_color: '#2e3440',
		icons: [{ src: artifactLaunchIconPath(id), sizes: '180x180', type: 'image/png' }]
	};
}

export const ARTIFACT_SOURCE_ROOT = '/app';

/** Keep runner caches and local environment files out of Git snapshots. */
export function ignoredSourceName(name) {
	const lower = name.toLowerCase();
	return (
		['.git', '.env', 'node_modules', '.svelte-kit', 'build'].includes(lower) ||
		lower.startsWith('.env.')
	);
}

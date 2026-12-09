/** Classify a devcontainer using the same labels and generated image names as discovery. */
import { parseImageReference } from './imageReference.js';

export function isDevcontainer(
	labels: Record<string, string> | undefined,
	image: string | undefined
): boolean {
	if (labels?.['devcontainer.config_file']?.trim()) return true;
	const repository = parseImageReference(image ?? '').repository;
	return /^(?:vsc|jb)-.+-uid$/.test(repository.slice(repository.lastIndexOf('/') + 1));
}

/** The solution of a devcontainer: the folder that holds its project folder on the host. */
export function containerSolution(localWorkspacePath: string | undefined): string | undefined {
	return localWorkspacePath?.split('/').filter(Boolean).at(-2);
}

/** Devcontainers, and Docker containers that the operator added, have apps in the dock. */
export function isAppContainer(container: {
	isDevcontainer: boolean;
	isPromoted?: boolean;
}): boolean {
	return container.isDevcontainer || Boolean(container.isPromoted);
}

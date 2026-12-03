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

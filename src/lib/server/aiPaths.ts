/** Canonical directory selection. This validates input; it is not an agent sandbox. */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

/** Accept existing directories at or below the mounted root after resolving symlinks. */
export async function aiDirectory(root: string, requested: string): Promise<string> {
	if (!isAbsolute(root) || !isAbsolute(requested) || requested.includes('\0'))
		throw new Error('Select an absolute workspace directory.');
	const [base, path] = await Promise.all([realpath(root), realpath(requested)]);
	const rest = relative(base, path);
	if (rest === '..' || rest.startsWith(`..${sep}`) || isAbsolute(rest))
		throw new Error('Directory is outside the workspace.');
	if (!(await stat(path)).isDirectory()) throw new Error('Select a directory.');
	return path;
}

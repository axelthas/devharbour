import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execPipe } from '../editor/exec.js';

const INPUT_LIMIT = 12 * 1024 * 1024;
const SOURCE_LIMIT = 8 * 1024 * 1024;

/** Match only a portable relative app path and never allow Git infrastructure or local secrets. */
function validPath(path: unknown): path is string {
	return (
		typeof path === 'string' &&
		path.length <= 512 &&
		path.split('/').length <= 24 &&
		path
			.split('/')
			.every(
				(part) =>
					Boolean(part) &&
					part !== '.' &&
					part !== '..' &&
					!part.includes('\\') &&
					![...part].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
					!['.git', '.env', 'node_modules', '.svelte-kit', 'build'].includes(part.toLowerCase()) &&
					!part.toLowerCase().startsWith('.env.')
			)
	);
}

/** Validate the entire snapshot before creating files in a fresh dashboard scratch directory. */
export function parseDraftSnapshot(text: string) {
	if (Buffer.byteLength(text) > INPUT_LIMIT) throw new Error('Draft snapshot is too large.');
	const data: unknown = JSON.parse(text);
	if (!Array.isArray(data) || data.length > 2000) throw new Error('Invalid draft snapshot.');
	let used = 0;
	const paths = new Set<string>();
	return data.map((file: { path?: unknown; body?: unknown; executable?: unknown }) => {
		if (
			!file ||
			!validPath(file.path) ||
			paths.has(file.path) ||
			typeof file.body !== 'string' ||
			file.body.length % 4 !== 0 ||
			typeof file.executable !== 'boolean'
		) {
			throw new Error('Draft snapshot contains an invalid source file.');
		}
		const body = Buffer.from(file.body, 'base64');
		if (body.toString('base64') !== file.body)
			throw new Error('Draft source has invalid encoding.');
		used += body.length;
		if (used > SOURCE_LIMIT) throw new Error('Draft source is too large.');
		paths.add(file.path);
		return { path: file.path, body, executable: file.executable };
	});
}

/** Stream a snapshot from the networkless runner. Never pass its output to a shell or tar extractor. */
export async function saveDraftTree(containerId: string, directory: string) {
	const { connection, output } = await execPipe(
		containerId,
		['node', '/opt/devharbour/snapshot.mjs'],
		{ user: 'node' }
	);
	const timer = setTimeout(() => output.destroy(new Error('Draft snapshot timed out.')), 20_000);
	const chunks: Buffer[] = [];
	let length = 0;
	try {
		for await (const chunk of output) {
			const bytes = Buffer.from(chunk);
			length += bytes.length;
			if (length > INPUT_LIMIT) throw new Error('Draft snapshot is too large.');
			chunks.push(bytes);
		}
	} finally {
		clearTimeout(timer);
		connection.destroy();
	}
	if (!length)
		throw new Error('Could not read the draft source. Check that it contains only regular files.');
	for (const file of parseDraftSnapshot(Buffer.concat(chunks).toString('utf8'))) {
		const path = join(directory, file.path);
		await mkdir(dirname(path), { recursive: true, mode: 0o700 });
		await writeFile(path, file.body, { flag: 'wx', mode: file.executable ? 0o700 : 0o600 });
	}
}

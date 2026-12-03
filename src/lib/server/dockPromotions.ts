/**
 * Docker containers that the operator added to the dock. DevHarbour then treats them like
 * devcontainers: a Terminal app and one HTTP app per published TCP port.
 *
 * A promotion is stored under the stable container identity (Compose project and service, or
 * the container name), so it survives a recreate. The file lives next to the saved port
 * settings. Writes are serialized and published by atomic rename.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { containerScope, serviceOverridesFile } from './serviceIdentities.js';

const MAX_PROMOTIONS = 1024;
let writes: Promise<void> = Promise.resolve();

/** The promotion key of one container: a hash of its stable identity. */
export function dockPromotionKey(labels: Record<string, string>, name: string): string {
	return createHash('sha256')
		.update(JSON.stringify(['dock', ...containerScope(labels, name)]))
		.digest('hex');
}

/** DOCK_PROMOTIONS_FILE, or dock-promotions.json next to the saved port settings. */
export function dockPromotionsFile(): string {
	return (
		process.env.DOCK_PROMOTIONS_FILE ??
		join(dirname(serviceOverridesFile()), 'dock-promotions.json')
	);
}

/** Missing storage starts empty. A corrupt file throws, and a save never overwrites it. */
export async function readDockPromotions(file = dockPromotionsFile()): Promise<Set<string>> {
	try {
		const body = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown; keys?: unknown };
		if (body?.version !== 1 || !Array.isArray(body.keys))
			throw new Error('Invalid dock promotion storage');
		for (const key of body.keys)
			if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))
				throw new Error('Invalid dock promotion entry');
		return new Set(body.keys as string[]);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
		throw error;
	}
}

/** Add or remove one promotion with a serialized read-modify-write. */
export function saveDockPromotion(
	key: string,
	promoted: boolean,
	file = dockPromotionsFile()
): Promise<void> {
	const result = writes.then(async () => {
		if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid dock promotion key');
		const keys = await readDockPromotions(file);
		if (promoted) keys.add(key);
		else keys.delete(key);
		if (keys.size > MAX_PROMOTIONS) throw new Error('Too many dock promotions');
		await mkdir(dirname(file), { recursive: true });
		const temporary = `${file}.${randomUUID()}.tmp`;
		try {
			await writeFile(
				temporary,
				JSON.stringify({ version: 1, keys: [...keys].sort() }, null, 2) + '\n',
				{
					mode: 0o600,
					flag: 'wx'
				}
			);
			await rename(temporary, file);
		} finally {
			await rm(temporary, { force: true });
		}
	});
	writes = result.catch(() => {});
	return result;
}

/** Export regular app source files from the private draft working tree. */
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ARTIFACT_SOURCE_ROOT, ignoredSourceName } from './source-policy.mjs';

const LIMIT = 8 * 1024 * 1024;
let used = 0;
const files = [];

/** Walk without following links and reject truncated or changing source files. */
async function collect(root, relative = '') {
	for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
		if (ignoredSourceName(entry.name)) continue;
		const path = relative ? `${relative}/${entry.name}` : entry.name;
		if (path.length > 512 || path.split('/').length > 24)
			throw new Error('Draft path is too long.');
		if (entry.isDirectory()) {
			await collect(root, path);
			continue;
		}
		if (!entry.isFile() || files.length >= 2000)
			throw new Error('Draft contains an unsupported entry.');
		const handle = await open(
			join(root, path),
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
		);
		try {
			const stat = await handle.stat();
			if (!stat.isFile() || used + stat.size > LIMIT) throw new Error('Draft source is too large.');
			const data = Buffer.alloc(stat.size + 1);
			let offset = 0;
			while (offset < data.length) {
				const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
				if (!bytesRead) break;
				offset += bytesRead;
			}
			const after = await handle.stat();
			if (offset !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
				throw new Error('Draft source changed while saving.');
			used += offset;
			files.push({
				path,
				body: data.subarray(0, offset).toString('base64'),
				executable: Boolean(stat.mode & 0o100)
			});
		} finally {
			await handle.close();
		}
	}
}

await collect(ARTIFACT_SOURCE_ROOT);
process.stdout.write(JSON.stringify(files));

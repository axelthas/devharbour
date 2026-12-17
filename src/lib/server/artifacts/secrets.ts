import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const APP_SECRET_DIR = '/run/devharbour-secrets';
const MAX_SECRET = 32_768;
const KEY = /^[a-z][a-z0-9_]{0,63}$/;
const directory = join(
	process.env.DASHBOARD_ARTIFACT_ROOT ?? '/dashboard-ai/artifacts',
	'.secrets'
);

/** Store one operator-provided secret outside any artifact repository. */
export async function saveArtifactSecret(name: string, value: string, root = directory) {
	if (!KEY.test(name))
		throw new Error('Secret names use lowercase letters, digits and underscores.');
	if (!value || Buffer.byteLength(value) > MAX_SECRET)
		throw new Error('Supply a nonempty secret of up to 32 KiB.');
	await mkdir(root, { recursive: true, mode: 0o700 });
	const tmp = join(root, `.secret-${randomUUID()}`);
	try {
		await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
		await rename(tmp, join(root, name));
	} finally {
		await rm(tmp, { force: true });
	}
}

/** Read only the named approved secrets; do not follow symbolic links. */
export async function artifactSecrets(names: readonly string[], root = directory) {
	const result = new Map<string, Buffer>();
	for (const name of names) {
		if (!KEY.test(name)) throw new Error('Invalid approved secret name.');
		const file = await open(
			join(root, name),
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
		).catch(() => {
			throw new Error(`Configure the app secret ${name} before starting this version.`);
		});
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SECRET || stat.mode & 0o077)
				throw new Error(`Invalid app secret file: ${name}.`);
			const value = await file.readFile();
			if (!value.length || value.length > MAX_SECRET)
				throw new Error(`Invalid app secret file: ${name}.`);
			result.set(name, value);
		} finally {
			await file.close();
		}
	}
	return result;
}

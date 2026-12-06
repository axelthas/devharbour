/**
 * The operator's acceptance of the terms of a VS Code tunnel. DevHarbour keeps one record
 * in its data volume and passes `--accept-server-license-terms` to the CLI only when the
 * record exists.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writableDirectory } from '../editor/runtime.js';
import { VSCODE_CLI_VERSION } from './cli.js';

const shared = globalThis as typeof globalThis & { __devharbourVscodeDevAccepted?: boolean };

/** True when the deployment enables the feature. */
export function vscodeDevEnabled(): boolean {
	return process.env.VSCODE_DEV_ENABLED === '1';
}

/** Path of the acceptance record: the data volume in production, a temporary directory in development. */
async function recordPath(): Promise<string> {
	const directory = await writableDirectory([
		process.env.VSCODE_DEV_DATA_DIR,
		'/data/vscode-dev',
		join(tmpdir(), 'devharbour-vscode-dev')
	]);
	return join(directory, 'acceptance.json');
}

/** True when the operator accepted the terms in this DevHarbour. */
export async function termsAccepted(): Promise<boolean> {
	if (shared.__devharbourVscodeDevAccepted) return true;
	try {
		const record = JSON.parse(await readFile(await recordPath(), 'utf8')) as {
			acceptedAt?: unknown;
		};
		shared.__devharbourVscodeDevAccepted = typeof record.acceptedAt === 'string';
	} catch {
		shared.__devharbourVscodeDevAccepted = false;
	}
	return shared.__devharbourVscodeDevAccepted;
}

/** Record the acceptance with its time and the CLI version. */
export async function acceptTerms(): Promise<void> {
	if (await termsAccepted()) return;
	const record = { acceptedAt: new Date().toISOString(), cliVersion: VSCODE_CLI_VERSION };
	await writeFile(await recordPath(), `${JSON.stringify(record, null, '\t')}\n`, { mode: 0o600 });
	shared.__devharbourVscodeDevAccepted = true;
}

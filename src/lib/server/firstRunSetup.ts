/**
 * First-run setup: the operator sets the login password in the browser.
 *
 * The host command stores the digest of a one-time setup code beside the managed
 * configuration and prints a link with the code. This module checks a submitted code
 * against that digest, replaces the login password, and removes the code file. The
 * code works once and expires. Repeated wrong codes remove the file, and the operator
 * then needs `devharbour reset-password`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { replacePassword } from './auth';
import { settingsOperation } from './settings';
import type { SettingsSnapshot } from '../settings/types';

const MAX_WRONG_CODES = 10;
let wrongCodes = 0;

interface SetupRecord {
	digest: string;
	expiresAt: number;
}

/** The setup code file of a managed instance, or undefined for a direct deployment. */
function setupFile(): string | undefined {
	const config = process.env.DEVHARBOUR_CONFIG;
	return config && config.startsWith('/') ? `${config}.setup.json` : undefined;
}

/** Read a valid, unexpired setup record. A missing or malformed file gives undefined. */
function readRecord(now: number): SetupRecord | undefined {
	const file = setupFile();
	if (!file) return undefined;
	try {
		const record = JSON.parse(readFileSync(file, 'utf8')) as Partial<SetupRecord>;
		if (typeof record.digest !== 'string' || !/^[a-f0-9]{64}$/.test(record.digest))
			return undefined;
		if (typeof record.expiresAt !== 'number' || record.expiresAt * 1000 <= now) return undefined;
		return { digest: record.digest, expiresAt: record.expiresAt };
	} catch {
		return undefined;
	}
}

/** Remove the setup code file. A missing file is not an error. */
function removeRecord(): void {
	const file = setupFile();
	if (!file) return;
	try {
		unlinkSync(file);
	} catch {
		/* Already removed. */
	}
}

/** Report whether an unused, unexpired setup code exists. This reveals no secret. */
export function setupPending(now = Date.now()): boolean {
	return readRecord(now) !== undefined;
}

export type SetupResult = 'done' | 'wrong-code' | 'unavailable';

/**
 * Replace the login password when the setup code is correct.
 * A password that the settings bridge rejects throws its SettingsError; the code stays valid.
 */
export async function completeSetup(
	code: string,
	password: string,
	now = Date.now()
): Promise<SetupResult> {
	const record = readRecord(now);
	if (!record) return 'unavailable';
	const digest = createHash('sha256').update(code).digest();
	if (!timingSafeEqual(digest, Buffer.from(record.digest, 'hex'))) {
		if (++wrongCodes >= MAX_WRONG_CODES) {
			wrongCodes = 0;
			removeRecord();
		}
		return 'wrong-code';
	}
	const current = await settingsOperation<SettingsSnapshot>({ operation: 'read' });
	await settingsOperation({
		operation: 'password',
		revision: current.revision,
		password,
		live: true
	});
	removeRecord();
	wrongCodes = 0;
	replacePassword(password);
	return 'done';
}

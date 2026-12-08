import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { settingsOperation } = vi.hoisted(() => ({ settingsOperation: vi.fn() }));
vi.mock('./settings', () => ({ settingsOperation }));

import { resetAuthStateForTesting, validatePassword } from './auth';
import { completeSetup, setupPending } from './firstRunSetup';

const CODE = 'one-time-code-for-the-first-start-000000000';
const NEW_PASSWORD = 'a new long password';
let dir: string;
let file: string;

/** Write the setup record that the host command creates. */
function writeRecord(expiresAt = Math.floor(Date.now() / 1000) + 3600, code = CODE): void {
	const digest = createHash('sha256').update(code).digest('hex');
	writeFileSync(file, JSON.stringify({ schemaVersion: 1, digest, expiresAt }), { mode: 0o600 });
}

describe('first-run setup', () => {
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'devharbour-setup-'));
		process.env.DEVHARBOUR_CONFIG = join(dir, 'config.json');
		process.env.DASHBOARD_PASSWORD = 'the generated first password';
		file = `${process.env.DEVHARBOUR_CONFIG}.setup.json`;
		resetAuthStateForTesting();
		settingsOperation.mockReset();
		settingsOperation.mockResolvedValue({ revision: 'r1' });
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
		delete process.env.DEVHARBOUR_CONFIG;
		delete process.env.DASHBOARD_PASSWORD;
		resetAuthStateForTesting();
	});

	it('is not pending without a record, for a direct deployment, or after expiry', () => {
		expect(setupPending()).toBe(false);
		writeRecord(Math.floor(Date.now() / 1000) - 1);
		expect(setupPending()).toBe(false);
		writeRecord();
		expect(setupPending()).toBe(true);
		delete process.env.DEVHARBOUR_CONFIG;
		expect(setupPending()).toBe(false);
	});

	it('replaces the password once and removes the code', async () => {
		writeRecord();
		expect(await completeSetup(CODE, NEW_PASSWORD)).toBe('done');
		expect(settingsOperation).toHaveBeenLastCalledWith({
			operation: 'password',
			revision: 'r1',
			password: NEW_PASSWORD,
			live: true
		});
		expect(existsSync(file)).toBe(false);
		expect(await validatePassword(NEW_PASSWORD, 'client')).toBe('valid');
		expect(await validatePassword('the generated first password', 'client')).toBe('invalid');
		expect(await completeSetup(CODE, 'another long password')).toBe('unavailable');
	});

	it('keeps the code when the password is rejected', async () => {
		writeRecord();
		settingsOperation.mockResolvedValueOnce({ revision: 'r1' });
		settingsOperation.mockRejectedValueOnce(new Error('rejected'));
		await expect(completeSetup(CODE, 'short')).rejects.toThrow('rejected');
		expect(setupPending()).toBe(true);
		expect(await validatePassword('the generated first password', 'client')).toBe('valid');
	});

	it('refuses a wrong code and removes the record after repeated wrong codes', async () => {
		writeRecord();
		for (let attempt = 0; attempt < 9; attempt += 1)
			expect(await completeSetup('wrong', NEW_PASSWORD)).toBe('wrong-code');
		expect(setupPending()).toBe(true);
		expect(await completeSetup('wrong', NEW_PASSWORD)).toBe('wrong-code');
		expect(setupPending()).toBe(false);
		expect(settingsOperation).not.toHaveBeenCalled();
	});
});

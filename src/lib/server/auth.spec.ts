import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	AUTH_COOKIE_NAME,
	assertAuthConfigured,
	createSession,
	isCookieHeaderAuthenticated,
	isSessionValid,
	replacePassword,
	resetAuthStateForTesting,
	revokeSession,
	sessionTokenFromCookieHeader,
	validatePassword
} from './auth';

const PASSWORD = 'correct horse battery staple';

describe('dashboard authentication', () => {
	beforeEach(() => {
		process.env.DASHBOARD_PASSWORD = PASSWORD;
		resetAuthStateForTesting();
	});

	afterEach(() => {
		delete process.env.DASHBOARD_PASSWORD;
		resetAuthStateForTesting();
	});

	it('requires a configured password', () => {
		delete process.env.DASHBOARD_PASSWORD;
		expect(() => assertAuthConfigured()).toThrow(/DASHBOARD_PASSWORD/);
	});

	it('replaces the password at once and keeps only the session that changed it', async () => {
		const mine = createSession();
		const other = createSession();
		replacePassword('a new long password', mine);
		expect(await validatePassword('a new long password', 'client')).toBe('valid');
		expect(await validatePassword(PASSWORD, 'client')).toBe('invalid');
		expect(isSessionValid(mine)).toBe(true);
		expect(isSessionValid(other)).toBe(false);
		expect(() => replacePassword('')).toThrow();
	});

	it('reads the saved password of a managed instance before the environment value', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'devharbour-auth-'));
		try {
			writeFileSync(join(dir, 'password-1'), 'the saved long password\n');
			writeFileSync(
				join(dir, 'config.json'),
				JSON.stringify({ settings: { 'password-file': 'password-1' } })
			);
			process.env.DEVHARBOUR_CONFIG = join(dir, 'config.json');
			resetAuthStateForTesting();
			expect(await validatePassword('the saved long password', 'client')).toBe('valid');
			expect(await validatePassword(PASSWORD, 'client')).toBe('invalid');
			// An unreadable saved file keeps the environment value.
			process.env.DASHBOARD_PASSWORD = PASSWORD;
			process.env.DEVHARBOUR_CONFIG = join(dir, 'missing.json');
			resetAuthStateForTesting();
			expect(await validatePassword(PASSWORD, 'client')).toBe('valid');
		} finally {
			delete process.env.DEVHARBOUR_CONFIG;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('validates the configured password', async () => {
		expect(await validatePassword(PASSWORD, 'client')).toBe('valid');
		expect(await validatePassword('wrong', 'client')).toBe('invalid');
	});

	it('throttles a client after repeated failures', async () => {
		for (let attempt = 0; attempt < 4; attempt += 1) {
			expect(await validatePassword('wrong', 'client', 1_000)).toBe('invalid');
		}
		expect(await validatePassword('wrong', 'client', 1_000)).toBe('throttled');
		expect(await validatePassword(PASSWORD, 'client', 1_001)).toBe('throttled');
		expect(await validatePassword(PASSWORD, 'client', 61_001)).toBe('valid');
	});

	it('counts concurrent failures before the password check completes', async () => {
		const results = await Promise.all(
			Array.from({ length: 8 }, () => validatePassword('wrong', 'client', 1_000))
		);
		expect(results.filter((result) => result === 'invalid')).toHaveLength(4);
		expect(results.filter((result) => result === 'throttled')).toHaveLength(4);
	});

	it('forgets failures after the lockout window', async () => {
		for (let attempt = 0; attempt < 4; attempt += 1) {
			expect(await validatePassword('wrong', 'client', 1_000)).toBe('invalid');
		}
		expect(await validatePassword('wrong', 'client', 61_001)).toBe('invalid');
	});

	it('creates and revokes opaque sessions', () => {
		const token = createSession();
		expect(token).not.toContain(PASSWORD);
		expect(isSessionValid(token)).toBe(true);
		revokeSession(token);
		expect(isSessionValid(token)).toBe(false);
	});

	it('reads and validates the session cookie', () => {
		const token = createSession();
		const cookieHeader = `theme=dark; ${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; other=value`;
		expect(sessionTokenFromCookieHeader(cookieHeader)).toBe(token);
		expect(isCookieHeaderAuthenticated(cookieHeader)).toBe(true);
		expect(isCookieHeaderAuthenticated(`${AUTH_COOKIE_NAME}=invalid`)).toBe(false);
	});

	it('rejects malformed cookie values', () => {
		expect(sessionTokenFromCookieHeader(`${AUTH_COOKIE_NAME}=%E0%A4%A`)).toBeUndefined();
		expect(sessionTokenFromCookieHeader(undefined)).toBeUndefined();
	});
});

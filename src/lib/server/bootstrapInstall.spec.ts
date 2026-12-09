import { describe, expect, it } from 'vitest';
import { hasHostKey } from './bootstrapInstall';

describe('hasHostKey', () => {
	it('accepts a plain and a hashed host key line', () => {
		expect(
			hasHostKey('# Host gitlab.com found: line 3\ngitlab.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5\n')
		).toBe(true);
		expect(
			hasHostKey('# Host gitlab.com found: line 1\n|1|c2FsdA==|aGFzaA== ssh-rsa AAAAB3Nza\n')
		).toBe(true);
	});

	it('rejects output without a key line, also when it names the host', () => {
		expect(hasHostKey('')).toBe(false);
		expect(hasHostKey('# Host gitlab.com found: line 3\n')).toBe(false);
		expect(hasHostKey('gitlab.com\n')).toBe(false);
		expect(hasHostKey('do_known_hosts: hostkeys_foreach failed for gitlab.com\n')).toBe(false);
	});
});

import { describe, expect, it } from 'vitest';
import {
	CODE_SERVER_VERSION,
	EDITOR_ROOT,
	editorArch,
	emptyEntriesTar,
	runtimeMarker,
	runtimePath
} from './runtime';

describe('editor runtime', () => {
	it('maps machine names to release architectures', () => {
		expect(editorArch('x86_64')).toBe('amd64');
		expect(editorArch('aarch64')).toBe('arm64');
		expect(editorArch('riscv64')).toBeUndefined();
	});

	it('keeps the runtime and its completion marker below the editor root', () => {
		expect(runtimePath('amd64')).toBe(
			`${EDITOR_ROOT}/code-server-${CODE_SERVER_VERSION}-linux-amd64`
		);
		expect(runtimeMarker('arm64')).toBe(`code-server-${CODE_SERVER_VERSION}-linux-arm64.complete`);
	});

	it('builds ustar entries with a valid checksum and the end blocks', () => {
		const tar = emptyEntriesTar([
			{ name: 'opt/', mode: 0o755 },
			{ name: 'marker', mode: 0o644, owner: 1000, group: 1000 }
		]);
		expect(tar.length).toBe(2 * 512 + 1024);
		for (const offset of [0, 512]) {
			const header = Buffer.from(tar.subarray(offset, offset + 512));
			const stored = parseInt(header.subarray(148, 154).toString('ascii'), 8);
			header.fill(' ', 148, 156);
			expect(header.reduce((sum, byte) => sum + byte, 0)).toBe(stored);
			expect(header.subarray(257, 262).toString('ascii')).toBe('ustar');
		}
		expect(tar.subarray(0, 4).toString('ascii')).toBe('opt/');
		expect(String.fromCharCode(tar[156])).toBe('5');
		expect(String.fromCharCode(tar[512 + 156])).toBe('0');
		expect(tar.subarray(512 + 108, 512 + 115).toString('ascii')).toBe('0001750');
		expect(tar.subarray(1024).every((byte) => byte === 0)).toBe(true);
	});

	it('refuses absolute and oversized entry names', () => {
		expect(() => emptyEntriesTar([{ name: '/etc/passwd', mode: 0o644 }])).toThrow();
		expect(() => emptyEntriesTar([{ name: 'a'.repeat(100), mode: 0o644 }])).toThrow();
	});
});

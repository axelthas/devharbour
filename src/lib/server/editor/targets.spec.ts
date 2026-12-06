import { describe, expect, it } from 'vitest';
import { devcontainerExtensions } from './targets';

/** Build the labels of a container from devcontainer metadata entries. */
function labels(metadata: unknown) {
	return { 'devcontainer.metadata': JSON.stringify(metadata) };
}

describe('devcontainer extensions', () => {
	it('merges the entries in order and applies removals', () => {
		expect(
			devcontainerExtensions(
				labels([
					{ customizations: { vscode: { extensions: ['a.one', 'b.two'] } } },
					{ remoteUser: 'dev' },
					{ customizations: { vscode: { extensions: ['-a.one', 'c.three', 'b.two', 7] } } }
				])
			)
		).toEqual(['b.two', 'c.three']);
	});

	it('returns nothing for a missing, invalid or unrelated label', () => {
		expect(devcontainerExtensions(undefined)).toEqual([]);
		expect(devcontainerExtensions({ 'devcontainer.metadata': '{' })).toEqual([]);
		expect(
			devcontainerExtensions(labels({ customizations: { vscode: { extensions: 'x.y' } } }))
		).toEqual([]);
	});
});

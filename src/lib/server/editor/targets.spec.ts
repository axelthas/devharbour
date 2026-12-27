import { describe, expect, it } from 'vitest';
import { artifactEditorRefusal, devcontainerExtensions } from './targets';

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

describe('web app editor targets', () => {
	const app = 'a'.repeat(64);

	it('accepts containers that are not web app runners', () => {
		expect(artifactEditorRefusal({})).toBeUndefined();
	});

	it('accepts only the draft runner of a branch', () => {
		const draft = { 'devharbour.artifact.id': app, 'devharbour.artifact.role': 'draft' };
		expect(artifactEditorRefusal(draft)).toBeUndefined();
		for (const role of ['published', 'build', 'secrets-stage'])
			expect(artifactEditorRefusal({ ...draft, 'devharbour.artifact.role': role })).toMatch(
				/read-only/
			);
	});

	it('refuses a draft runner without a valid app ID', () => {
		expect(
			artifactEditorRefusal({
				'devharbour.artifact.id': '../x',
				'devharbour.artifact.role': 'draft'
			})
		).toMatch(/app ID/);
	});
});

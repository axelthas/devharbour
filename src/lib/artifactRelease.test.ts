import { describe, expect, it } from 'vitest';
import { artifactWorkflow, publishedRelease, type WorkflowInput } from './artifactRelease';

const published = { v3: { commit: 'published-metadata', workingCommit: 'one', published: true } };
const base: WorkflowInput = {
	working: 'clean',
	commit: 'one',
	versions: published,
	editable: true,
	connected: true
};

describe('artifact workflow stage', () => {
	it('shows new work before any earlier published version', () => {
		expect(artifactWorkflow({ ...base, working: 'changed' })).toMatchObject({
			stage: 'changes',
			title: 'Changes to review'
		});
		expect(artifactWorkflow({ ...base, working: 'editing' })).toMatchObject({
			stage: 'changes',
			title: 'Agent working'
		});
	});

	it('does not assume an unchecked working copy is clean', () => {
		expect(artifactWorkflow({ ...base, working: 'unknown' })).toMatchObject({
			stage: 'changes',
			title: 'Working copy needs a check'
		});
	});

	it('shows a newer commit rather than an earlier published version', () => {
		expect(artifactWorkflow({ ...base, commit: 'two' })).toMatchObject({ stage: 'commits' });
	});

	it('shows when the current commit is saved but not published', () => {
		const versions = { ...published, v4: { commit: 'metadata', workingCommit: 'two' } };
		expect(artifactWorkflow({ ...base, commit: 'two', versions })).toMatchObject({
			stage: 'versions',
			title: 'Saved as v4'
		});
	});

	it('shows when the current working commit is published', () => {
		expect(artifactWorkflow(base)).toMatchObject({
			stage: 'marketplace',
			title: 'Published as v3'
		});
	});

	it('distinguishes an installed release from a connected working copy', () => {
		const installed = { tag: 'v2', commit: 'one' };
		const input = { ...base, versions: undefined, connected: false, installed };
		expect(artifactWorkflow(input)).toMatchObject({
			stage: 'marketplace',
			title: 'Installed from v2',
			next: 'Connect to GitLab before pushing changes.'
		});
		expect(artifactWorkflow({ ...input, connected: true })).toMatchObject({
			stage: 'marketplace',
			title: 'Installed from v2',
			next: 'This commit matches the installed Marketplace release.'
		});
		expect(artifactWorkflow({ ...input, commit: 'two' })).toMatchObject({ stage: 'commits' });
	});

	it('describes a local commit without falsely claiming it is backed up', () => {
		expect(artifactWorkflow({ ...base, versions: undefined, connected: false })).toMatchObject({
			stage: 'commits',
			next: 'Back up or connect to GitLab before saving a version.'
		});
	});

	it('does not suggest releasing a read-only install', () => {
		expect(artifactWorkflow({ ...base, versions: undefined, editable: false })).toMatchObject({
			stage: 'commits',
			next: 'Fork this artifact to make and release changes.'
		});
	});
});

describe('published release summary', () => {
	it('reports a saved version and whether it is listed', () => {
		const versions = {
			v2: { commit: 'meta', workingCommit: 'one' },
			v3: { commit: 'm3', workingCommit: 'one', published: true }
		};
		expect(publishedRelease({ commit: 'one', versions })).toEqual({
			tag: 'v3',
			marketplace: 'listed'
		});
		expect(publishedRelease({ commit: 'one', versions: { v2: versions.v2 } })).toEqual({
			tag: 'v2',
			marketplace: 'saved'
		});
	});

	it('falls back to the installed release, then to no version', () => {
		const installed = { tag: 'v1', commit: 'one' };
		expect(publishedRelease({ commit: 'one', installed })).toEqual({
			tag: 'v1',
			marketplace: 'installed'
		});
		expect(publishedRelease({ commit: 'two', installed })).toEqual({ marketplace: 'none' });
		// A version that was run after the first install is still an installed Marketplace version.
		expect(
			publishedRelease({
				commit: 'two',
				installed,
				installedVersions: { v1: 'one', v2: 'two' }
			})
		).toEqual({ tag: 'v2', marketplace: 'installed' });
	});
});

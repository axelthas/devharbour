import { beforeEach, describe, expect, it, vi } from 'vitest';
import { artifactEditable, forgetOriginAccess, ownsOrigin, requireEditable } from './ownership.js';

const { forge } = vi.hoisted(() => ({
	forge: { status: vi.fn(), canContribute: vi.fn() }
}));
vi.mock('./marketplace.js', () => ({ marketplace: forge }));

const own = {
	projectId: 90406614,
	path: 'TernDev/sandbox/axel/brimis-big-catch',
	webUrl: 'https://gitlab.com/TernDev/sandbox/axel/brimis-big-catch'
};

beforeEach(() => {
	vi.resetAllMocks();
	forgetOriginAccess();
	forge.status.mockResolvedValue({ source: { host: 'gitlab.com' }, hasToken: true });
	forge.canContribute.mockResolvedValue(true);
});

describe('artifact editability', () => {
	it('keeps installs from an owned origin project editable', async () => {
		expect(await artifactEditable({ origin: own, source: 'capture-id' }, 'page')).toBe(true);
		expect(
			await artifactEditable({ origin: own, source: { remote: `${own.webUrl}.git` } }, 'webapp')
		).toBe(true);
		expect(forge.canContribute).toHaveBeenCalledWith(own.projectId, 'gitlab.com');
		// The second check uses the cached answer.
		expect(forge.canContribute).toHaveBeenCalledTimes(1);
	});

	it('keeps installs without contributor access read-only', async () => {
		forge.canContribute.mockResolvedValue(false);
		expect(await artifactEditable({ origin: own }, 'page')).toBe(false);
		await expect(requireEditable({ origin: own }, 'webapp')).rejects.toThrow(
			'This web app is installed read-only. Fork it to edit.'
		);
	});

	it('does not ask GitLab about an origin on another host or without a token', async () => {
		const other = { ...own, webUrl: 'https://gitlab.example/team/page' };
		expect(await ownsOrigin(other)).toBe(false);
		forge.status.mockResolvedValue({ source: { host: 'gitlab.com' }, hasToken: false });
		expect(await ownsOrigin(own)).toBe(false);
		expect(forge.canContribute).not.toHaveBeenCalled();
	});

	it('keeps local artifacts and linked projects editable without a GitLab check', async () => {
		expect(await artifactEditable({ source: 'capture-id' }, 'page')).toBe(true);
		expect(await artifactEditable({}, 'webapp')).toBe(true);
		expect(await artifactEditable({ origin: own, sourceLink: { projectId: 1 } }, 'page')).toBe(
			true
		);
		expect(forge.canContribute).not.toHaveBeenCalled();
	});

	it('keeps a Git import without a Marketplace origin read-only', async () => {
		expect(
			await artifactEditable({ source: { remote: 'https://example.com/app.git' } }, 'webapp')
		).toBe(false);
	});
});

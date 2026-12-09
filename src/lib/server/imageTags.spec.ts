import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageTagsResponse, listImageTags, orderByDate, orderTags } from './imageTags';

describe('orderTags', () => {
	it('puts latest first and newer versions before older versions', () => {
		expect(orderTags(['1.0.2', '1.0', 'latest', '1.0.10', '1.0.4'])).toEqual([
			'latest',
			'1.0.10',
			'1.0.4',
			'1.0.2',
			'1.0'
		]);
	});
	it('drops signature tags, unsafe names and values that are not text', () => {
		expect(orderTags(['sha256-abc.sig', '-bad', 'a b', 7, '1.0', '1.0'])).toEqual(['1.0']);
		expect(orderTags(null)).toEqual([]);
	});
});

describe('orderByDate', () => {
	it('puts the newest version first and versions without a date last', () => {
		const versions = [
			{ name: 'latest', sha: 'b', date: '2026-03-01T00:00:00.000Z' },
			{ name: 'unknown', sha: '' },
			{ name: '1.1', sha: 'b', date: '2026-03-01T00:00:00.000Z' },
			{ name: '2.0-rc', sha: 'c', date: '2026-04-01T00:00:00.000Z' },
			{ name: '1.0', sha: 'a', date: '2026-01-01T00:00:00.000Z' }
		];
		expect(orderByDate(versions).map((version) => version.name)).toEqual([
			'2.0-rc',
			'latest',
			'1.1',
			'1.0',
			'unknown'
		]);
	});
});

/** A registry with a single-platform version `1.0` and a newer multi-platform version `latest`. */
function registry(calls: { url: string; auth?: string }[]) {
	const documents: Record<string, { body: unknown; digest?: string }> = {
		'/tags/list?n=1000': { body: { tags: ['1.0', 'latest', 'sha256-abc.sig'] } },
		'/manifests/1.0': {
			body: { config: { digest: 'sha256:c1' } },
			digest: 'sha256:' + '1'.repeat(64)
		},
		'/blobs/sha256:c1': { body: { created: '2026-01-01T00:00:00Z' } },
		'/manifests/latest': {
			body: {
				manifests: [
					{ digest: 'sha256:att', platform: { os: 'unknown' } },
					{ digest: 'sha256:p2', platform: { os: 'linux' } }
				]
			},
			digest: 'sha256:' + '2'.repeat(64)
		},
		'/manifests/sha256:p2': { body: { config: { digest: 'sha256:c2' } } },
		'/blobs/sha256:c2': { body: { created: '2026-02-01T00:00:00Z' } }
	};
	return async (url: string, init: { headers: Record<string, string> }) => {
		calls.push({ url, auth: init.headers.Authorization });
		if (url.includes('/token?')) return new Response(JSON.stringify({ token: 'anonymous' }));
		const entry = documents[url.replace('https://ghcr.io/v2/axelthas/devharbour', '')];
		if (!entry) return new Response('absent', { status: 404 });
		return new Response(JSON.stringify(entry.body), {
			headers: entry.digest ? { 'Docker-Content-Digest': entry.digest } : {}
		});
	};
}

describe('listImageTags', () => {
	afterEach(() => vi.unstubAllGlobals());
	it('reads an anonymous token, the versions and their dates, and caches the result', async () => {
		const calls: { url: string; auth?: string }[] = [];
		vi.stubGlobal('fetch', registry(calls));
		const result = await listImageTags(true, 1000);
		expect(result.repository).toBe('ghcr.io/axelthas/devharbour');
		expect(result.versions).toEqual([
			{ name: 'latest', sha: '2'.repeat(12), date: '2026-02-01T00:00:00.000Z' },
			{ name: '1.0', sha: '1'.repeat(12), date: '2026-01-01T00:00:00.000Z' }
		]);
		expect(calls[0].url).toContain('scope=repository:axelthas/devharbour:pull');
		expect(calls[1]).toEqual({
			url: 'https://ghcr.io/v2/axelthas/devharbour/tags/list?n=1000',
			auth: 'Bearer anonymous'
		});
		const count = calls.length;
		await listImageTags(false, 2000);
		expect(calls).toHaveLength(count);
		const response = imageTagsResponse(result);
		expect(response.tags).toEqual(['latest', '1.0']);
		expect(response.refs?.local).toEqual([]);
		expect(response.refs?.tags).toEqual(result.versions);
	});
	it('keeps a version without a date when its manifest cannot be read', async () => {
		vi.stubGlobal('fetch', async (url: string) =>
			url.includes('/token?')
				? new Response(JSON.stringify({ token: 'anonymous' }))
				: url.includes('/tags/list')
					? new Response(JSON.stringify({ tags: ['9.9'] }))
					: new Response('no', { status: 500 })
		);
		expect((await listImageTags(true)).versions).toEqual([{ name: '9.9', sha: '' }]);
	});
	it('fails when the registry refuses', async () => {
		vi.stubGlobal('fetch', async () => new Response('no', { status: 503 }));
		await expect(listImageTags(true)).rejects.toThrow('503');
	});
});

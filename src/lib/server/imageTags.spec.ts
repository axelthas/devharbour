import { afterEach, describe, expect, it, vi } from 'vitest';
import { listImageTags, orderTags } from './imageTags';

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

describe('listImageTags', () => {
	afterEach(() => vi.unstubAllGlobals());
	it('reads an anonymous token, then the tag list, and caches the result', async () => {
		const calls: { url: string; auth?: string }[] = [];
		vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string> }) => {
			calls.push({ url, auth: init.headers.Authorization });
			const body = url.includes('/token?') ? { token: 'anonymous' } : { tags: ['1.0', 'latest'] };
			return new Response(JSON.stringify(body));
		});
		const result = await listImageTags(true, 1000);
		expect(result.repository).toBe('ghcr.io/axelthas/devharbour');
		expect(result.tags).toEqual(['latest', '1.0']);
		expect(calls[0].url).toContain('scope=repository:axelthas/devharbour:pull');
		expect(calls[1]).toEqual({
			url: 'https://ghcr.io/v2/axelthas/devharbour/tags/list?n=1000',
			auth: 'Bearer anonymous'
		});
		await listImageTags(false, 2000);
		expect(calls).toHaveLength(2);
	});
	it('fails when the registry refuses', async () => {
		vi.stubGlobal('fetch', async () => new Response('no', { status: 503 }));
		await expect(listImageTags(true)).rejects.toThrow('503');
	});
});

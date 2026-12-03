import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dockPromotionKey, readDockPromotions, saveDockPromotion } from './dockPromotions';

const compose = {
	'com.docker.compose.project': 'swim',
	'com.docker.compose.service': 'keycloak',
	'com.docker.compose.project.working_dir': '/srv/swim'
};
let directory = '';
afterEach(async () => {
	if (directory) await rm(directory, { recursive: true, force: true });
});

/** A storage file in a fresh temporary folder. */
async function storage() {
	directory = await mkdtemp(join(tmpdir(), 'dock-promotions-'));
	return join(directory, 'dock-promotions.json');
}

describe('dock promotion key', () => {
	it('follows the Compose service, not the container name or replica', () => {
		expect(dockPromotionKey(compose, '/swim-keycloak-1')).toBe(
			dockPromotionKey(compose, '/swim-keycloak-2')
		);
		expect(dockPromotionKey({ ...compose, 'com.docker.compose.service': 'db' }, '/x')).not.toBe(
			dockPromotionKey(compose, '/x')
		);
	});
	it('uses the name of a standalone container', () => {
		expect(dockPromotionKey({}, '/grafana')).toBe(dockPromotionKey({}, 'grafana'));
		expect(dockPromotionKey({}, '/grafana')).not.toBe(dockPromotionKey({}, '/registry'));
	});
});

describe('dock promotion storage', () => {
	it('starts empty, adds and removes keys, and serializes writes', async () => {
		const file = await storage();
		expect(await readDockPromotions(file)).toEqual(new Set());
		const a = dockPromotionKey(compose, '/a');
		const b = dockPromotionKey({}, '/b');
		await Promise.all([saveDockPromotion(a, true, file), saveDockPromotion(b, true, file)]);
		expect(await readDockPromotions(file)).toEqual(new Set([a, b]));
		await saveDockPromotion(a, false, file);
		expect(await readDockPromotions(file)).toEqual(new Set([b]));
	});
	it('refuses invalid keys and never overwrites a corrupt file', async () => {
		const file = await storage();
		await expect(saveDockPromotion('nope', true, file)).rejects.toThrow('Invalid');
		await writeFile(file, '{"version":2}');
		await expect(readDockPromotions(file)).rejects.toThrow('Invalid');
		await expect(saveDockPromotion(dockPromotionKey({}, '/c'), true, file)).rejects.toThrow();
		expect(await readFile(file, 'utf8')).toBe('{"version":2}');
	});
});

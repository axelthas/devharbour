import { describe, expect, it } from 'vitest';
import { artifactDescription, needsUpdateReview, parseAppManifest } from './manifest';

const need = { key: 'flight_data', protocol: 'nats', access: 'read' };

/** Build a manifest with the given needs and optional overrides. */
function manifest(needs: unknown[] = [need], overrides: Record<string, unknown> = {}) {
	return JSON.stringify({ kind: 'webapp', templateVersion: 1, needs, ...overrides });
}

describe('web app manifest', () => {
	it('accepts portable needs with no service addresses or secret values', () => {
		const portable = { ...need, matchHint: 'Flight data', secret: 'nats_reader', optional: true };
		expect(parseAppManifest(manifest([portable])).needs).toEqual([portable]);
		expect(parseAppManifest(manifest([])).needs).toEqual([]);
	});

	it.each([
		['invalid JSON', '{', 'Invalid devharbour.app.json.'],
		['unsupported kind', manifest([], { kind: 'page' }), 'Manifest kind must be webapp.'],
		[
			'unsupported version',
			manifest([], { templateVersion: 2 }),
			'Unsupported app template version.'
		],
		['non-array needs', manifest([], { needs: {} }), 'Manifest needs must be an array.'],
		['duplicate keys', manifest([need, need]), 'Manifest need keys must be unique.'],
		['ambiguous key', manifest([{ ...need, key: 'flight-data' }]), 'Need 1 has an invalid key.'],
		[
			'invalid protocol',
			manifest([{ ...need, protocol: 'other' }]),
			'Need 1 has an unsupported protocol.'
		],
		[
			'invalid access',
			manifest([{ ...need, access: 'write' }]),
			'Need 1 has an invalid access declaration.'
		],
		[
			'invalid optional flag',
			manifest([{ ...need, optional: 'true' }]),
			'Need 1 has an invalid optional flag.'
		],
		[
			'local binding',
			manifest([{ ...need, address: 'nats://local:4222' }]),
			'Need 1 contains an unsupported field.'
		],
		[
			'secret value',
			manifest([{ ...need, secret: 'not a secret name!' }]),
			'Need 1 has an invalid secret name.'
		]
	])('rejects %s', (_label, text, message) => {
		expect(() => parseAppManifest(text)).toThrow(message);
	});
});

describe('manifest update review', () => {
	const existing = parseAppManifest(manifest());

	it.each([
		['new need', [need, { ...need, key: 'logging' }]],
		['removed need', []],
		['protocol change', [{ ...need, protocol: 'http' }]],
		['write access', [{ ...need, access: 'read-write' }]],
		['secret change', [{ ...need, secret: 'new_name' }]],
		['match hint change', [{ ...need, matchHint: 'FDP' }]],
		['optional flag change', [{ ...need, optional: true }]]
	])('requires a binding review for %s', (_label, needs) => {
		expect(needsUpdateReview(existing, parseAppManifest(manifest(needs)))).toBe(true);
	});

	it('does not require a binding review for field order, need order, or explicit defaults', () => {
		const extra = { ...need, key: 'logging' };
		const reordered = { access: 'read', optional: false, protocol: 'nats', key: 'flight_data' };
		expect(
			needsUpdateReview(
				parseAppManifest(manifest([need, extra])),
				parseAppManifest(manifest([extra, reordered]))
			)
		).toBe(false);
	});
	it('keeps a normalized description and does not treat it as an access change', () => {
		const described = parseAppManifest(
			manifest([need], { description: '  Live   flight list.  ' })
		);
		expect(described.description).toBe('Live flight list.');
		expect(needsUpdateReview(parseAppManifest(manifest()), described)).toBe(false);
		expect(parseAppManifest(manifest([need], { description: ' ' }))).not.toHaveProperty(
			'description'
		);
	});

	it.each([
		['non-text', 42],
		['too long', 'x'.repeat(281)],
		['control character', 'a\u0007b']
	])('rejects a %s description', (_label, description) => {
		expect(() => parseAppManifest(manifest([need], { description }))).toThrow(
			'Manifest description must be text of up to 280 characters.'
		);
	});

	it('normalizes operator descriptions with the same rules', () => {
		expect(artifactDescription('a\n  b')).toBe('a b');
		expect(artifactDescription('')).toBeUndefined();
		expect(() => artifactDescription('x'.repeat(281))).toThrow('up to 280 characters');
	});
});

/** Run against the built server modules; no provider or network is contacted. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	beginOAuth,
	finishOAuth,
	oauthCallback,
	oauthIdentity,
	parseOAuth,
	saveOAuthToken
} from '../../build/lib/server/brain/upstreamOAuth.js';

const host = 'https://issuer.example.invalid';
const origin = 'https://dashboard.example.invalid';
const connection = {
	id: 'fixture',
	url: 'https://mcp.example.invalid/mcp',
	oauth: parseOAuth(host, 'fixture-public', 'read')
};

test('OAuth identity binds only the exact public connection metadata', () => {
	const identity = oauthIdentity(connection);
	assert.equal(
		oauthIdentity({ ...connection, oauth: { ...connection.oauth, accessToken: 'not-public' } }),
		identity
	);
	for (const change of [
		{ id: 'other' },
		{ url: 'https://other.example.invalid/mcp' },
		{ oauth: { ...connection.oauth, issuer: 'https://other.example.invalid/' } },
		{ oauth: { ...connection.oauth, clientId: 'other-client' } },
		{ oauth: { ...connection.oauth, scope: 'write' } },
		{ version: 'a'.repeat(32) }
	])
		assert.notEqual(oauthIdentity({ ...connection, ...change }), identity);
});

/** Return standard discovery metadata for the disposable test provider. */
function metadata(patch = {}) {
	return {
		issuer: host,
		authorization_endpoint: `${host}/authorize`,
		token_endpoint: `${host}/token`,
		response_types_supported: ['code'],
		token_endpoint_auth_methods_supported: ['none'],
		code_challenge_methods_supported: ['S256'],
		...patch
	};
}

test('OAuth binds the code to the original session, resource, redirect URI, and PKCE verifier', async (t) => {
	const requests = [];
	t.mock.method(globalThis, 'fetch', async (input, init) => {
		const url = new URL(input);
		assert.equal(url.origin, host);
		assert.equal(init.redirect, 'error');
		if (url.pathname !== '/token') return Response.json(metadata());
		requests.push(new URLSearchParams(init.body));
		return Response.json({
			access_token: 'fixture-access-token',
			token_type: 'Bearer',
			expires_in: 120
		});
	});
	const started = await beginOAuth(connection, origin, 'operator-one');
	const authorization = new URL(started.authorizationUrl);
	const fields = authorization.searchParams;
	const state = fields.get('state');
	assert.equal(authorization.origin, host);
	assert.equal(fields.get('client_id'), connection.oauth.clientId);
	assert.equal(fields.get('scope'), 'read');
	assert.equal(fields.get('redirect_uri'), oauthCallback(origin));
	assert.equal(fields.get('resource'), connection.url);
	assert.equal(fields.get('code_challenge_method'), 'S256');
	await assert.rejects(
		finishOAuth(connection, origin, 'different-operator', state, 'fixture-code')
	);
	await assert.rejects(
		finishOAuth(
			{ ...connection, url: 'https://other.example.invalid/mcp' },
			origin,
			'operator-one',
			state,
			'fixture-code'
		)
	);
	await assert.rejects(
		finishOAuth(
			{ ...connection, version: 'a'.repeat(32) },
			origin,
			'operator-one',
			state,
			'fixture-code'
		)
	);
	assert.equal(requests.length, 0);
	const saved = await finishOAuth(connection, origin, 'operator-one', state, 'fixture-code');
	await assert.rejects(finishOAuth(connection, origin, 'operator-one', state, 'fixture-code'));
	assert.equal(requests.length, 1);
	const body = requests[0];
	assert.equal(body.get('code'), 'fixture-code');
	assert.equal(body.get('grant_type'), 'authorization_code');
	assert.equal(body.get('redirect_uri'), oauthCallback(origin));
	assert.equal(body.get('resource'), connection.url);
	assert.equal(body.get('client_id'), 'fixture-public');
	assert.equal(
		createHash('sha256').update(body.get('code_verifier')).digest('base64url'),
		fields.get('code_challenge')
	);
	const directory = await mkdtemp(join(tmpdir(), 'dh-oauth-test-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, 'token.json');
	await saveOAuthToken(path, saved);
	assert.equal((await stat(path)).mode & 0o777, 0o600);
	assert.equal(JSON.parse(await readFile(path, 'utf8')).token, 'fixture-access-token');
});

test('OAuth refuses foreign issuer metadata and login or token destinations', async (t) => {
	let override = {};
	t.mock.method(globalThis, 'fetch', async () => Response.json(metadata(override)));
	for (override of [
		{ issuer: 'https://other.example.invalid' },
		{ authorization_endpoint: 'https://other.example.invalid/authorize' },
		{ token_endpoint: 'https://other.example.invalid/token' },
		{ code_challenge_methods_supported: ['plain'] }
	])
		await assert.rejects(beginOAuth(connection, origin, 'operator'));
	assert.throws(() => oauthCallback('http://dashboard.example.invalid'));
});

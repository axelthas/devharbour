/** OAuth for operator-managed MCP connections with a registered public client. */
import { createHash, randomBytes } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
	discoverAuthorizationServerMetadata,
	exchangeAuthorization,
	startAuthorization
} from '@modelcontextprotocol/sdk/client/auth.js';

type Metadata = NonNullable<Awaited<ReturnType<typeof discoverAuthorizationServerMetadata>>>;
export interface GatewayOAuth {
	issuer: string;
	clientId: string;
	scope?: string;
}
export interface OAuthConnection {
	id: string;
	url: string;
	oauth: GatewayOAuth;
	version?: string;
}

const CALLBACK = '/api/settings/mcp-gateway/oauth/callback';
const LIFETIME = 5 * 60_000;
const MAX_BYTES = 64 * 1024;

/** Parse an HTTPS URL with no embedded credentials or fragment. */
function httpsUrl(value: string) {
	const url = new URL(value);
	if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search)
		throw new Error('An HTTPS URL without credentials, query or fragment is required.');
	return url;
}

/** Validate public OAuth client settings before saving them or making network requests. */
export function parseOAuth(issuer: unknown, clientId: unknown, scope: unknown): GatewayOAuth {
	if (
		typeof issuer !== 'string' ||
		issuer.length > 2048 ||
		typeof clientId !== 'string' ||
		!clientId.length ||
		clientId.length > 256 ||
		!/^[!-~]+$/.test(clientId) ||
		(scope !== undefined &&
			(typeof scope !== 'string' || scope.length > 1024 || !/^[ -~]*$/.test(scope)))
	)
		throw new Error('Invalid OAuth issuer, client ID or scopes.');
	return { issuer: httpsUrl(issuer).href, clientId, scope: scope?.trim() || undefined };
}

/** Bind client registration and saved tokens to this exact resource and issuer. */
export function oauthIdentity(connection: OAuthConnection): string {
	return createHash('sha256')
		.update(
			JSON.stringify([
				connection.id,
				connection.url,
				connection.oauth,
				...(connection.version ? [connection.version] : [])
			])
		)
		.digest('hex');
}

/** Compute the callback only from the dashboard origin already checked by its write policy. */
export function oauthCallback(origin: string): string {
	const url = new URL(origin);
	if (
		url.protocol !== 'https:' &&
		!(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
	)
		throw new Error('Open DevHarbour over HTTPS to use OAuth.');
	return new URL(CALLBACK, url.origin).href;
}

/** A bounded fetch for the exact HTTPS destinations permitted by the current OAuth phase. */
function guardedFetch(allowed: (target: URL) => boolean) {
	return async (input: string | URL, init?: RequestInit) => {
		const url = httpsUrl(String(input));
		if (!allowed(url)) throw new Error('Unexpected OAuth destination.');
		const timeout = AbortSignal.timeout(8_000);
		const signal = init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
		const response = await fetch(url, { ...init, redirect: 'error', signal });
		let size = 0;
		const body = response.body?.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					size += chunk.byteLength;
					if (size > MAX_BYTES) controller.error(new Error('OAuth response is too large.'));
					else controller.enqueue(chunk);
				}
			})
		);
		return new Response(body ?? null, { status: response.status, headers: response.headers });
	};
}

interface Pending {
	identity: string;
	session: string;
	origin: string;
	metadata: Metadata;
	codeVerifier: string;
	expires: number;
}
const pending = new Map<string, Pending>();
const starting = new Set<string>();

/** Start a single-use PKCE sign-in bound to the current human dashboard session. */
export async function beginOAuth(connection: OAuthConnection, origin: string, session: string) {
	for (const [state, entry] of pending) if (entry.expires <= Date.now()) pending.delete(state);
	if (pending.size + starting.size >= 24 || starting.has(session))
		throw new Error('OAuth sign-in is busy.');
	starting.add(session);
	try {
		const redirectUrl = oauthCallback(origin);
		const issuer = httpsUrl(connection.oauth.issuer);
		const metadata = await discoverAuthorizationServerMetadata(issuer, {
			fetchFn: guardedFetch((target) => target.origin === issuer.origin)
		});
		if (
			!metadata ||
			httpsUrl(metadata.issuer).href !== issuer.href ||
			!metadata.code_challenge_methods_supported?.includes('S256') ||
			(metadata.token_endpoint_auth_methods_supported &&
				!metadata.token_endpoint_auth_methods_supported.includes('none')) ||
			!metadata.authorization_endpoint ||
			httpsUrl(metadata.authorization_endpoint).origin !== issuer.origin ||
			!metadata.token_endpoint ||
			httpsUrl(metadata.token_endpoint).origin !== issuer.origin
		)
			throw new Error(
				'OAuth issuer does not advertise supported public-client endpoints and PKCE.'
			);
		const state = randomBytes(32).toString('base64url');
		const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
			metadata,
			clientInformation: { client_id: connection.oauth.clientId },
			redirectUrl,
			state,
			scope: connection.oauth.scope,
			resource: connection.url
		});
		pending.set(state, {
			identity: oauthIdentity(connection),
			session,
			origin,
			metadata,
			codeVerifier,
			expires: Date.now() + LIFETIME
		});
		return { authorizationUrl: authorizationUrl.href };
	} finally {
		starting.delete(session);
	}
}

/** Consume one transaction before exchanging its code; never exchange for another session. */
export async function finishOAuth(
	connection: OAuthConnection,
	origin: string,
	session: string,
	state: string,
	code: string
) {
	const entry = pending.get(state);
	if (
		!entry ||
		entry.session !== session ||
		entry.origin !== origin ||
		entry.expires <= Date.now() ||
		entry.identity !== oauthIdentity(connection)
	)
		throw new Error('OAuth sign-in expired or did not match this session.');
	pending.delete(state);
	const tokenEndpoint = httpsUrl(entry.metadata.token_endpoint!);
	const tokens = await exchangeAuthorization(connection.oauth.issuer, {
		metadata: entry.metadata,
		clientInformation: { client_id: connection.oauth.clientId },
		authorizationCode: code,
		codeVerifier: entry.codeVerifier,
		redirectUri: oauthCallback(origin),
		resource: connection.url,
		fetchFn: guardedFetch((target) => target.href === tokenEndpoint.href)
	});
	if (
		tokens.token_type.toLowerCase() !== 'bearer' ||
		tokens.access_token.length > 8192 ||
		!/^[A-Za-z0-9._~+/-]+=*$/.test(tokens.access_token)
	)
		throw new Error('Unsupported OAuth access token.');
	return {
		identity: entry.identity,
		token: tokens.access_token,
		expires: tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000
	};
}

/** Write completed OAuth credentials atomically with private permissions. */
export async function saveOAuthToken(path: string, value: Awaited<ReturnType<typeof finishOAuth>>) {
	const temporary = join(dirname(path), `.oauth-${randomBytes(16).toString('hex')}.tmp`);
	const file = await open(temporary, 'wx', 0o600);
	try {
		try {
			await file.writeFile(JSON.stringify(value));
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(temporary, path);
	} finally {
		await unlink(temporary).catch(() => {});
	}
}

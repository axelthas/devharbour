/**
 * GitLab OAuth sign-in for the artifact marketplace. DevHarbour is a public OAuth client: it
 * uses the authorization code flow with PKCE and has no client secret. The owner registers one
 * GitLab application with the redirect URI that DevHarbour shows. This module holds only the
 * protocol steps. The marketplace module stores the grant and decides when to refresh it.
 */
import { createHash, randomBytes } from 'node:crypto';
import { MARKETPLACE_OAUTH_CALLBACK_PATH } from '../../artifactMarketplace.js';

/** One scope covers the REST API (list, publish, fork, topics) and Git over HTTPS. */
export const OAUTH_SCOPE = 'api';
const CLIENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FLOW_TTL = 10 * 60_000;
const MAX_FLOWS = 8;
const MAX_TOKEN = 4096;

/** A stored OAuth grant. The marketplace keeps it in a private file. */
export interface OAuthGrant {
	host: string;
	clientId: string;
	redirectUri: string;
	accessToken: string;
	refreshToken: string;
	/** Epoch milliseconds when the access token expires. */
	expiresAt: number;
	scope: string;
	account: string;
	/** GitLab documents the PKCE verifier as a parameter of the refresh request. */
	codeVerifier: string;
}

/** A sign-in that the owner started and GitLab has not yet returned. */
export interface PendingFlow {
	host: string;
	clientId: string;
	redirectUri: string;
	verifier: string;
	expires: number;
}

/** Error with a message that is safe to show. `grant` is true when GitLab refused the grant. */
export class OAuthError extends Error {
	constructor(
		message: string,
		readonly grant = false
	) {
		super(message);
	}
}

/** Validate an OAuth application ID. An empty value means that OAuth is not configured. */
export function parseClientId(value: unknown): string | undefined {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text) return undefined;
	if (!CLIENT_ID.test(text)) {
		throw new OAuthError('Paste the application ID from GitLab, without spaces.');
	}
	return text;
}

/** Build the callback URL from the public origin of this DevHarbour. */
export function callbackUrl(origin: string): string {
	return new URL(MARKETPLACE_OAUTH_CALLBACK_PATH, origin).href;
}

/** Encode bytes as base64url without padding, as RFC 7636 requires. */
const base64url = (value: Buffer) => value.toString('base64url');

/** Derive the S256 challenge from a PKCE verifier as specified by RFC 7636. */
export function pkceChallenge(verifier: string): string {
	return base64url(createHash('sha256').update(verifier).digest());
}

/** Create a PKCE verifier and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
	const verifier = base64url(randomBytes(48));
	const challenge = pkceChallenge(verifier);
	return { verifier, challenge };
}

/** Build the GitLab authorization URL for one pending flow. */
export function authorizeUrl(input: {
	host: string;
	clientId: string;
	redirectUri: string;
	state: string;
	challenge: string;
}): string {
	const url = new URL(`https://${input.host}/oauth/authorize`);
	url.search = new URLSearchParams({
		client_id: input.clientId,
		redirect_uri: input.redirectUri,
		response_type: 'code',
		state: input.state,
		scope: OAUTH_SCOPE,
		code_challenge: input.challenge,
		code_challenge_method: 'S256'
	}).toString();
	return url.href;
}

/**
 * Keep pending flows in process memory. A state is random, single use and expires after ten
 * minutes. A restart drops pending flows; the owner then starts the sign-in again.
 */
export function createFlows(now: () => number = Date.now) {
	const flows = new Map<string, PendingFlow>();

	/** Remove expired flows and keep only the newest ones. */
	function prune() {
		for (const [state, flow] of flows) if (flow.expires <= now()) flows.delete(state);
		while (flows.size >= MAX_FLOWS) flows.delete(flows.keys().next().value!);
	}

	/** Store a flow and return its state. */
	function start(flow: Omit<PendingFlow, 'expires'>): string {
		prune();
		const state = base64url(randomBytes(32));
		flows.set(state, { ...flow, expires: now() + FLOW_TTL });
		return state;
	}

	/** Return and remove the flow of a state, or undefined when it is unknown or expired. */
	function take(state: string): PendingFlow | undefined {
		const flow = flows.get(state);
		flows.delete(state);
		return flow && flow.expires > now() ? flow : undefined;
	}

	return { start, take };
}

interface TokenResponse {
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
	scope: string;
}

/** Return a string field of a token response, or throw when it is missing or too long. */
function tokenField(body: Record<string, unknown>, name: string): string {
	const value = body[name];
	if (typeof value !== 'string' || !value || value.length > MAX_TOKEN || /\s/.test(value)) {
		throw new OAuthError('GitLab returned an incomplete sign-in response.');
	}
	return value;
}

/**
 * Post one token request to GitLab: a code exchange or a refresh. Redirects are refused, so
 * the code and the refresh token go only to the configured host.
 */
export async function tokenRequest(
	fetcher: typeof fetch,
	host: string,
	params: Record<string, string>,
	now: () => number = Date.now
): Promise<TokenResponse> {
	const started = now();
	const response = await fetcher(`https://${host}/oauth/token`, {
		method: 'POST',
		redirect: 'manual',
		signal: AbortSignal.timeout(20_000),
		headers: {
			accept: 'application/json',
			'content-type': 'application/x-www-form-urlencoded'
		},
		body: new URLSearchParams(params).toString()
	}).catch(() => {
		throw new OAuthError(`Could not connect to ${host} to sign in.`);
	});
	const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
	if (!response.ok) {
		// invalid_grant: the code or the refresh token is expired, used or revoked.
		if (body.error === 'invalid_grant') {
			throw new OAuthError('GitLab ended the sign-in. Connect to GitLab again.', true);
		}
		if (body.error === 'invalid_client') {
			throw new OAuthError(
				'GitLab rejected the application. Check the application ID and clear Confidential.'
			);
		}
		throw new OAuthError(`GitLab rejected the sign-in (HTTP ${response.status}).`);
	}
	const seconds = Number(body.expires_in);
	return {
		accessToken: tokenField(body, 'access_token'),
		refreshToken: tokenField(body, 'refresh_token'),
		// GitLab issues two-hour tokens by default. Self-managed instances can change that.
		expiresAt: started + (Number.isFinite(seconds) && seconds > 0 ? seconds : 7200) * 1000,
		scope: typeof body.scope === 'string' ? body.scope : OAUTH_SCOPE
	};
}

/** Validate a grant read from disk. Return undefined for a damaged or foreign file. */
export function parseGrant(text: string): OAuthGrant | undefined {
	try {
		const value = JSON.parse(text) as Partial<OAuthGrant>;
		const strings = [
			value.host,
			value.clientId,
			value.redirectUri,
			value.accessToken,
			value.refreshToken,
			value.scope,
			value.account,
			value.codeVerifier
		];
		if (strings.some((entry) => typeof entry !== 'string')) return undefined;
		if (typeof value.expiresAt !== 'number') return undefined;
		return value as OAuthGrant;
	} catch {
		return undefined;
	}
}

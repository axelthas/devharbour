/** Authenticated Settings API. Global hooks enforce session and same-origin writes. */
import { json } from '@sveltejs/kit';
import { AUTH_COOKIE_NAME, replacePassword } from '$lib/server/auth';
import { applyLiveSettings } from '$lib/server/liveSettings';
import { readSettings, settingsBody, settingsOperation, SettingsError } from '$lib/server/settings';
import type { SettingsSnapshot } from '$lib/settings/types';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
export const GET: RequestHandler = async () => json(await readSettings(), { headers });
interface SavedSettings extends SettingsSnapshot {
	liveChanges: string[];
	liveOnly: boolean;
}

/**
 * Save the settings and apply the changes that have the Live policy.
 * When every change is live, the last-applied state advances and nothing stays pending.
 */
async function saveSettings(body: Record<string, unknown>): Promise<SettingsSnapshot> {
	const before = await settingsOperation<SettingsSnapshot>({ operation: 'read' });
	const { liveChanges, liveOnly, ...saved } = await settingsOperation<SavedSettings>(body);
	if (!liveChanges.length) return saved;
	try {
		await applyLiveSettings(saved.config, liveChanges);
	} catch {
		return {
			...saved,
			liveError: 'Docker refused the change. It applies when you recreate DevHarbour.'
		};
	}
	if (!liveOnly) return { ...saved, liveApplied: liveChanges };
	const applied = await settingsOperation<SettingsSnapshot>({
		operation: 'mark-applied',
		revision: saved.revision,
		previous: before.config
	});
	return { ...applied, liveApplied: liveChanges };
}

export const POST: RequestHandler = async ({ request, cookies }) => {
	try {
		const body = await settingsBody(request);
		if (!['save', 'environment', 'password'].includes(String(body.operation)))
			throw new SettingsError('Unknown Settings operation.');
		if (body.operation === 'save') return json(await saveSettings(body), { headers });
		if (body.operation !== 'password') return json(await settingsOperation(body), { headers });
		// The login password applies at once. Other sessions end; this session stays.
		const saved = await settingsOperation({ ...body, live: true });
		replacePassword(String(body.password), cookies.get(AUTH_COOKIE_NAME));
		return json(saved, { headers });
	} catch (error) {
		return json(
			{ message: error instanceof SettingsError ? error.message : 'Settings could not be saved.' },
			{
				status: error instanceof SettingsError ? error.status : 500,
				headers
			}
		);
	}
};

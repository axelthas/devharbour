import { DevbootstrapError, guidedResponse, readCatalog } from '$lib/server/devbootstrapApi';
import { listGuidedRuns } from '$lib/server/guidedRuns';
import { WORKSPACE_ROOT } from '$lib/server/workspaces';
import type { GuidedStatus, GuidedUnavailableReason } from '$lib/guidedBootstrap';
import type { RequestHandler } from './$types';

const REASONS: Record<string, GuidedUnavailableReason> = {
	not_installed: 'not_installed',
	no_api: 'no_api',
	unsupported_schema_version: 'unsupported_schema'
};

/** Guided setup support of the installed Dev Bootstrap (`catalog`) and the guided runs. */
export const GET: RequestHandler = ({ request }) =>
	guidedResponse(async (): Promise<GuidedStatus> => {
		const runs = await listGuidedRuns();
		try {
			const catalog = await readCatalog(request.signal);
			return { available: true, catalog, workspaceRoot: WORKSPACE_ROOT, runs };
		} catch (cause) {
			if (!(cause instanceof DevbootstrapError)) throw cause;
			return {
				available: false,
				reason: REASONS[cause.code] ?? 'error',
				message: cause.message,
				workspaceRoot: WORKSPACE_ROOT,
				runs
			};
		}
	});

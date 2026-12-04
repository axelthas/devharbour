/** Present run status from the owning trackers and reuse the retained log viewer. */
import { getActiveRuns } from '$lib/server/bootstrapRuns';
import { getActiveBuilds } from '$lib/server/devcontainerBuilds';
import { getActiveComposeRuns } from '$lib/server/composeRuns';
import { listRunLogs } from '$lib/server/runLogs';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ depends }) => {
	depends('devharbour:activity');
	const logs = await listRunLogs();
	const retained = new Set(logs.map((log) => log.id));
	const live = [
		...getActiveRuns().map((run) => ({ ...run, label: 'Bootstrap', target: run.name })),
		...getActiveBuilds().map((run) => ({
			...run,
			label: 'Devcontainer build',
			target: run.repoName
		})),
		...getActiveComposeRuns().map((run) => ({ ...run, label: 'Compose', target: run.repoName }))
	];
	return {
		runs: [
			...live
				.filter((run) => !retained.has(run.id) || run.status === 'running')
				.map((run) => ({
					id: run.id,
					label: run.label,
					target: run.target,
					status: run.status,
					startedAt: run.startedAt,
					hasLog: false
				})),
			...logs
				.filter((log) => !live.some((run) => run.id === log.id && run.status === 'running'))
				.map((log) => ({
					id: log.id,
					label:
						log.kind === 'compose'
							? 'Compose'
							: log.kind === 'bootstrap'
								? 'Bootstrap'
								: 'Devcontainer build',
					target: log.name,
					status: log.exitCode === 0 ? 'success' : 'failed',
					startedAt: log.startedAt,
					hasLog: true
				}))
		]
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
			.slice(0, 100)
	};
};

/**
 * The guided bootstrap server modules against a fake `devbootstrap` program.
 * The fake writes canned schema 1 documents and records its arguments and stdin.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'guided-bootstrap-'));
const workspaces = join(root, 'workspaces');
const bin = join(root, 'devbootstrap');
const calls = join(root, 'calls.log');

const tool = { name: 'devbootstrap', version: '26.0.59', source_revision: 'abc', modified: false };

/** The fake program. `FAKE_APPLY` selects the end of `apply`. */
const script = `#!/bin/bash
printf '%s\\n' "$*" >> '${calls}'
input=""
[ "$2" = plan ] && input="$(cat)"
[ -n "$input" ] && printf 'stdin %s\\n' "$input" >> '${calls}'
case "$2" in
  catalog) echo '{"schema_version":1,"kind":"catalog","tool":${JSON.stringify(tool)},"commands":["catalog","describe","plan","apply"],"solutions":[{"id":"polaris-ice","display_name":"Polaris Ice","status":null,"message":null}]}' ;;
  describe)
    if [ "$6" = "missing" ]; then
      echo '{"schema_version":1,"kind":"error","tool":{},"error":{"code":"unknown_ref","message":"Ref missing does not exist"}}'; exit 2
    fi
    if [ -z "$6" ]; then
      echo '{"schema_version":1,"kind":"description","tool":{},"solution":{"id":"polaris-ice","display_name":"Polaris Ice","status":null,"message":null},"configuration_repository":null,"refs":{"default_branch":"main","release_branches":[],"tags":[]},"selected_ref":{"name":"","kind":"default_branch","commit":"f605"},"projects":[],"features":[],"package_versions":{},"tern_release_target":null,"defaults":{"destination_name":"git.polaris-ice","mode":"snapshot"}}'; exit 0
    fi
    echo '{"schema_version":1,"kind":"description","tool":{},"solution":{"id":"polaris-ice","display_name":"Polaris Ice","status":null,"message":null},"configuration_repository":null,"refs":null,"selected_ref":{"name":"26.0.65","kind":"tag","commit":"ea34"},"projects":[],"features":[],"package_versions":{},"tern_release_target":null,"defaults":{"destination_name":"git.polaris-ice","mode":"snapshot"}}' ;;
  plan)
    dest="$(printf '%s' "$input" | sed -E 's/.*"destination": *"([^"]*)".*/\\1/')"
    echo "{\\"schema_version\\":1,\\"kind\\":\\"plan\\",\\"tool\\":{},\\"plan_id\\":\\"sha256:feed\\",\\"created_at\\":\\"t\\",\\"request\\":{\\"solution\\":\\"polaris-ice\\",\\"destination\\":\\"$dest\\",\\"ref\\":\\"26.0.65\\"},\\"resolved\\":{\\"configuration_repository\\":{\\"name\\":\\"polaris-ice\\",\\"url\\":null,\\"ref\\":{\\"name\\":\\"26.0.65\\",\\"kind\\":\\"tag\\",\\"commit\\":\\"ea34\\"}},\\"projects\\":[{\\"name\\":\\"polaris-ice\\"}]},\\"phases\\":[\\"prepare_configuration\\",\\"clone_projects\\"],\\"effects\\":{},\\"warnings\\":[]}" ;;
  apply)
    echo 'Cloning polaris-ice' >&2
    echo '{"schema_version":1,"event":"started","time":"t","plan_id":"sha256:feed","destination":"x","phases":[]}'
    echo '{"schema_version":1,"event":"phase_started","time":"t","phase":"prepare_configuration","index":1,"total":2}'
    if [ "$FAKE_APPLY" = "sleep" ]; then trap 'echo "{\\"schema_version\\":1,\\"event\\":\\"cancelled\\",\\"time\\":\\"t\\",\\"phase\\":\\"prepare_configuration\\",\\"removed_destination\\":false}"; exit 130' TERM; echo "Ready to cancel" >&2; sleep 30 & wait; exit 143; fi
    echo '{"schema_version":1,"event":"finished","time":"t","status":"succeeded","destination":"x","metadata_file":"m"}' ;;
  *) echo "devbootstrap: error: argument command: invalid choice: '$1'" >&2; exit 2 ;;
esac
`;

// These tests start real processes in terminal sessions and wait for them to end, so they
// get more than the default limit of 5 s.
//
// The fake tool must not continue after its `wait`. A cancel stops the whole process tree.
// When the `sleep` child ended before the shell handled SIGTERM, `wait` returned, the script
// went on to print the `finished` event, and the run never reached `cancelled`.
vi.setConfig({ testTimeout: 30_000 });

type Api = typeof import('./devbootstrapApi');
type Runs = typeof import('./guidedRuns');
let api: Api;
let runs: Runs;

beforeAll(async () => {
	mkdirSync(workspaces);
	mkdirSync(join(workspaces, 'git.polaris-ice'));
	writeFileSync(join(workspaces, 'git.polaris-ice', 'file'), 'x');
	writeFileSync(bin, script);
	chmodSync(bin, 0o755);
	vi.stubEnv('WORKSPACE_ROOT', workspaces);
	vi.stubEnv('DEVBOOTSTRAP_BIN', bin);
	vi.stubEnv('GUIDED_BOOTSTRAP_DIR', join(root, 'state'));
	vi.resetModules();
	api = await import('./devbootstrapApi');
	runs = await import('./guidedRuns');
});

afterAll(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

const input = {
	solution: 'polaris-ice',
	ref: '26.0.65',
	folder: 'git.polaris-ice.26.0.65',
	projects: null,
	mode: null,
	excluded_features: [],
	gpu: false,
	shell_config: false,
	local_features: true
};

/** Wait until the run reaches one of the states. */
async function waitFor(id: string, states: string[]) {
	for (let i = 0; i < 800; i++) {
		const snapshot = await runs.readGuidedRun(id);
		if (states.includes(snapshot.state)) return snapshot;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw new Error(`Run did not reach ${states.join(' or ')}`);
}

describe('devbootstrap api', () => {
	it('reads the catalog', async () => {
		const catalog = await api.readCatalog();
		expect(catalog.solutions.map((s) => s.id)).toEqual(['polaris-ice']);
	});

	it('suggests a folder with the version when the default folder exists', async () => {
		const result = await api.describeSolution('polaris-ice', '26.0.65');
		expect(result).toMatchObject({
			suggestedFolder: 'git.polaris-ice.26.0.65',
			defaultFolderTaken: true,
			workspaceRoot: workspaces
		});
		expect(readFileSync(calls, 'utf8')).toContain(
			'api describe --solution polaris-ice --ref 26.0.65'
		);
	});

	it('uses the default branch name when Dev Bootstrap reports an empty ref name', async () => {
		const result = await api.describeSolution('polaris-ice', '');
		expect(result.description.selected_ref?.name).toBe('');
		expect(result.suggestedFolder).toBe('git.polaris-ice.main');
	});

	it('passes a Dev Bootstrap error on with its code', async () => {
		await expect(api.describeSolution('polaris-ice', 'missing')).rejects.toMatchObject({
			code: 'unknown_ref',
			status: 404
		});
	});

	it('refuses option-like values before it starts the program', async () => {
		await expect(api.describeSolution('--help', '')).rejects.toMatchObject({
			code: 'invalid_request'
		});
		await expect(api.describeSolution('polaris-ice', '--upload-pack=x')).rejects.toMatchObject({
			code: 'unknown_ref'
		});
	});

	it('writes the request itself, below the workspace root', async () => {
		expect(() => api.buildRequest({ ...input, folder: '../etc' })).toThrow(/simple name/);
		const request = api.buildRequest({ ...input, extra: 'ignored', backup: true });
		expect(request).toEqual({
			schema_version: 1,
			solution: 'polaris-ice',
			destination: join(workspaces, 'git.polaris-ice.26.0.65'),
			ref: '26.0.65',
			projects: null,
			mode: null,
			excluded_features: [],
			gpu: false,
			shell_config: false,
			backup: false,
			local_features: true
		});
	});

	it('refuses a folder that exists and is not empty', async () => {
		await expect(api.createPlan({ ...input, folder: 'git.polaris-ice' })).rejects.toMatchObject({
			code: 'destination_not_empty',
			status: 409
		});
	});

	it('plans, runs apply and reads its events', async () => {
		const plan = await api.createPlan(input);
		expect(plan.plan_id).toBe('sha256:feed');
		const started = await runs.startGuidedRun(plan.plan_id);
		expect(started).toMatchObject({
			folder: 'git.polaris-ice.26.0.65',
			solutionName: 'Polaris Ice'
		});
		const done = await waitFor(started.id, ['finished', 'failed']);
		expect(done).toMatchObject({ state: 'finished', exitCode: 0 });
		expect(done.log).toContain('Cloning polaris-ice');
		await runs.dismissGuidedRun(started.id);
		await expect(runs.readGuidedRun(started.id)).rejects.toMatchObject({ code: 'run_unknown' });
	});

	it('refuses a plan that this server did not make', async () => {
		await expect(runs.startGuidedRun('sha256:other')).rejects.toMatchObject({
			code: 'plan_unknown'
		});
	});

	it('cancels with SIGTERM, keeps the files and removes the folder on request', async () => {
		vi.stubEnv('FAKE_APPLY', 'sleep');
		const plan = await api.createPlan({ ...input, folder: 'git.cancel' });
		mkdirSync(join(workspaces, 'git.cancel'));
		const started = await runs.startGuidedRun(plan.plan_id);
		await vi.waitFor(
			async () => {
				const snapshot = await runs.readGuidedRun(started.id);
				expect(snapshot.log).toContain('Ready to cancel');
			},
			{ timeout: 10_000 }
		);
		await runs.cancelGuidedRun(started.id);
		const cancelled = await waitFor(started.id, ['cancelled', 'failed']);
		expect(cancelled.state).toBe('cancelled');
		expect(cancelled.folderExists).toBe(true);
		const removed = await runs.removeGuidedFolder(started.id);
		expect(removed.folderExists).toBe(false);
		expect(existsSync(join(workspaces, 'git.cancel'))).toBe(false);
		vi.stubEnv('FAKE_APPLY', '');
	});

	it('reports a tool without the machine interface', async () => {
		writeFileSync(
			bin,
			`#!/bin/bash\necho "usage: devbootstrap" >&2\necho "devbootstrap: error: argument: invalid choice: 'api'" >&2\nexit 2\n`
		);
		await expect(api.readCatalog()).rejects.toMatchObject({ code: 'no_api' });
		writeFileSync(bin, script);
	});
});

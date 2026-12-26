# DevHarbour

Formerly Devcontainer Dashboard. Use DevHarbour in visible product text. The brand
is the pixel puffin and DEVHARBOUR lettering of the CLI banner in
`scripts/devharbour_banner.py`. `python3 scripts/generate-brand-svgs.py` draws the
puffin icon `src/lib/assets/favicon.svg` and the full logo `static/devharbour-logo.svg`
from it; do not edit the vectors by hand. `static/apple-touch-icon.png` is rendered
from the puffin icon by `node scripts/generate-app-icons.mjs`. After a banner change,
run both scripts and commit the banner, vectors and PNG together.
New CLI and direct registry launches use the container name `devharbour`.
Isolated checkout builds default to unique `devharbour-local-*` names. Existing
saved configurations retain their name unless the operator explicitly sets
`instanceName` to `devharbour` in the configuration file to migrate the legacy
default. That edit makes no Docker calls. Both default
names use the volumes `devharbour_data`, `devharbour_history` and `devharbour_ai`. A volume with its
old name (`dashboard_data`, `ddash_zsh_data`, `dashboard_ai`) stays in use while it
exists and the new name does not; never copy, rename or delete those volumes. Keep repository/image references,
configuration keys, storage keys and the MCP server identifier compatible.

A SvelteKit web dashboard for managing and monitoring local Docker containers. Displays devcontainers and sandbox services with their exposed ports, and provides start/stop/restart controls with an integrated terminal.

## Managed Settings

Settings opens in the desktop main area at `/apps/devharbour/settings` (the phone
layout keeps `/settings`). The `devharbour` command has no setting flags: it only
controls the instance and selects the version. Each setting takes its explanation
and apply policy (`x-apply`: Live or Recreate) from `scripts/devharbour.schema.json`
and shows one pill. Live settings apply through `src/lib/server/liveSettings.ts`.
Settings edits the same host JSON as the Python CLI through
`src/lib/server/settings.ts` and `scripts/devharbour_settings.py`. The fixed
bridge owns the shared schema, flock and atomic writes. Keep secrets out of read
responses and preserve stale-editor checks. Save only is desired state. `devharbour_apply.py` runs reviewed recreation in a
separate, one-shot same-image helper, never by removing the web process from
inside itself. Keep the exact-container/revision guards, shared CLI lock and
redacted persistent ledger. Progress must reflect real phases and readiness.
See the Settings feature specification.

## Build & Test

```bash
npm run dev              # Start dev server (vite, host 0.0.0.0)
npm run build            # Production build (adapter-node)
npm run build:server     # Compile the custom Node server entry point
npm start                # Start the built HTTP and terminal WebSocket server
npm run preview          # Vite preview only, no terminal WebSocket support
npm run check            # svelte-check type checking
npm run lint             # prettier --check + eslint
npm run format           # prettier --write
npm run test:deployment  # Entrypoint and deployment regressions (no Docker needed)
npm run test:production  # Built custom-server smoke test (build both outputs first)
npm run test:gateway     # Standalone service-gateway regressions (build both outputs first)
npm run test:brain       # Brain MCP access regressions (no Docker or dependencies needed)
bash scripts/tests/container-smoke.sh # Build and test an isolated container deployment
npm run test:unit        # vitest (interactive watch mode)
npm run test:unit -- --run  # vitest single run
npm run test:e2e         # playwright (builds both outputs, runs npm start on port 4173)
npm run test             # deployment + unit + e2e combined
```

## Architecture

- **Framework**: SvelteKit with `@sveltejs/adapter-node`, Svelte 5 runes mode enforced project-wide
- **Styling**: Tailwind CSS v4 with Nord color palette via arbitrary hex values (e.g., `bg-[#2e3440]`)
- **Icons**: `lucide-svelte`
- **Docker**: `dockerode` connecting to `/var/run/docker.sock`
- **Terminal**: `node-pty` + `ws` WebSocket server on `/api/terminal`, rendered with `@xterm/xterm`
- **Authentication**: Required shared password creates opaque, process-local sessions; `src/hooks.server.ts` gates HTTP and `src/lib/server/terminal.ts` gates WebSocket upgrades
- **Deployment**: Multi-stage Docker build. The build image runs `npm run build && npm run build:server`; the runtime image starts the custom Node server on port 3000.
- **Server entry point**: `src/server.ts` creates the HTTP server, attaches the terminal WebSocket handler, and listens on `PORT`
- **Editor**: code-server on demand in a container, reached through `docker exec` and a Tailscale service origin; see [specification/feature_editor/feature_specification_editor.md](specification/feature_editor/feature_specification_editor.md). Modules in `src/lib/server/editor/` that `src/server.ts` imports use relative `.js` imports only. `node scripts/tests/editor-smoke.mjs` (after `npm run build:server`) needs Docker.
- **Brain shell access**: Opt-in MCP endpoint on its own listener. The operator grants ClickUp Brain shell access to individual containers; see [specification/feature_brain_access/feature_specification_brain_access.md](specification/feature_brain_access/feature_specification_brain_access.md)
- **Brain browser access**: The operator grants Brain a signed-in, headless DevHarbour browser for screenshots, recordings and optional input. Chromium runs unprivileged in `scripts/browser-host.mjs`; `src/lib/server/brain/browser.ts` owns sessions and the origin policy; `src/lib/server/brain/browserPage.ts` reads the page as refs, acts on them with a drawn pointer and feeds the operator live view; see [specification/feature_browser_access/feature_specification_browser_access.md](specification/feature_browser_access/feature_specification_browser_access.md)

### Environment variables

| Variable                            | Default                          | Purpose                                                                                                                                             |
| ----------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DASHBOARD_PASSWORD`                | required                         | Initial shared password; a password saved in Settings replaces it without a restart                                                                 |
| `WORKSPACE_ROOT`                    | `/workspaces`                    | Root directory scanned for local workspace discovery                                                                                                |
| `HOST_HOSTNAME`                     | `os.hostname()`                  | Displayed hostname in dashboard header                                                                                                              |
| `VSCODE_SSH_HOST`                   | (empty)                          | SSH host for VS Code remote URIs                                                                                                                    |
| `PRESETS_FILE`                      | `/data/presets.json`             | Path to bootstrap presets JSON file                                                                                                                 |
| `BOOTSTRAP_PROVIDERS_FILE`          | `/data/bootstrap-providers.json` | Path to bootstrap provider definitions                                                                                                              |
| `PORT`                              | `3000`                           | Port used by the custom server entry point                                                                                                          |
| `DASHBOARD_BIND_ADDRESS`            | `127.0.0.1`                      | Launcher publication address; pass `--bind-address`                                                                                                 |
| `SERVICE_PROXY_ENABLED`             | (empty)                          | Set to `1` to enable the opt-in service gateway                                                                                                     |
| `SERVICE_PROXY_HOST`                | (empty)                          | Operator-owned host route for gateway upstreams                                                                                                     |
| `SERVICE_PROXY_PORTS`               | (empty)                          | `port:http\|https\|off` policy overrides                                                                                                            |
| `EDITOR_IDLE_MINUTES`               | `30`                             | Minutes without a connection after which an editor stops (5 to 720)                                                                                 |
| `VSCODE_DEV_ENABLED`                | (empty)                          | `1` enables VS Code tunnels for vscode.dev (traffic passes a Microsoft service). Set by the `vscode-dev` setting                                    |
| `LOCAL_SERVICE_DOCK`                | (empty)                          | `1` serves apps and editors on `.localhost` origins. Set by the `local-service-dock` setting                                                        |
| `DDASH_OPENCHAMBER_FRAME_ANCESTORS` | (derived)                        | Origins that may frame OpenChamber in a devcontainer. The server derives it at start from `ORIGIN` or the local dock; it replaces an env-file value |
| `BRAIN_MCP_TOKEN`                   | (empty)                          | Bearer token that enables the Brain MCP endpoint (32 to 512 characters)                                                                             |
| `BRAIN_MCP_TOKEN_FILE`              | (empty)                          | Absolute path of a file with the token; use instead of `BRAIN_MCP_TOKEN`                                                                            |
| `BRAIN_MCP_PORT`                    | `3100`                           | Port of the dedicated Brain MCP listener                                                                                                            |
| `BRAIN_MCP_PUBLIC_URL`              | (empty)                          | Public HTTPS URL of the endpoint, shown in the Brain panel                                                                                          |

### Runtime notes

- The dashboard SSR load in [src/routes/(desktop)/+layout.server.ts](<src/routes/(desktop)/+layout.server.ts>) is the authoritative entry for initial container and workspace data.
- The client polling endpoint is [src/routes/api/containers/+server.ts](src/routes/api/containers/+server.ts); keep its response shape aligned with the page load data.
- Workspace discovery lives in [src/lib/server/workspaces.ts](src/lib/server/workspaces.ts) and merges in-memory bootstrap and devcontainer build sessions.
- Bootstrap provider loading lives in [src/lib/server/bootstrap.ts](src/lib/server/bootstrap.ts), with a fallback to `~/.devbootstrap` if no providers file exists.
- Runtime startup fails when `DASHBOARD_PASSWORD` is empty. Sessions are in memory and end on logout, browser close, or process restart.
- Keep `DASHBOARD_PASSWORD` excluded from terminal child-process environments in [src/lib/server/terminal.ts](src/lib/server/terminal.ts).
- The service gateway is disabled unless `SERVICE_PROXY_ENABLED=1`. When enabled, [src/routes/service/+page.server.ts](src/routes/service/+page.server.ts) is the authoritative viewer contract: the server validates the container/port and picks the iframe target. Keep the client-side `src/lib/serviceTargets.ts` free of server imports.
- The Brain MCP endpoint is disabled unless `BRAIN_MCP_TOKEN` or `BRAIN_MCP_TOKEN_FILE` is set. `src/server.ts` reads the token, removes `BRAIN_MCP_TOKEN` from its environment, and starts a separate listener; never route MCP requests through the dashboard listener. Only dashboard routes create grants, except Autogrant: when the operator turns on the `brain-autogrant` setting, `acquire_access` (`src/lib/server/brain/autogrant.ts`) opens automatic grants with the same inspection as a manual grant, never to the DevHarbour container itself. The Brain browser cannot turn Autogrant on. The MCP tool set never includes Docker, network, host or settings operations.
- Brain modules that `src/server.ts` imports (`src/lib/server/brain/` except `targets.ts` and `http.ts`) use relative `.js` imports only. Grants and executions live on `globalThis`, shared by both server bundles.
- Container startup also fails if `/var/run/docker.sock` is missing, inaccessible, or group setup fails. Do not change host socket permissions.
- `/healthz` is a public production-only application readiness probe with no sensitive state. It does not check Docker daemon availability.
- Use `npm start`, not Vite preview, for production and terminal integration checks.

### Route structure

| Route                                                  | Purpose                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `/`                                                    | Main dashboard: SSR loads containers via `+page.server.ts`, polls `/api/containers` every 5s      |
| `/service`                                             | Identity-validated service viewer; SSR load decides the iframe target                             |
| `/service-proxy/[id]/[port]/`                          | Opt-in authenticated streaming gateway to a running container web service                         |
| `/demo/playwright`                                     | Playwright test target page                                                                       |
| `/setup`                                               | One-time first-run page that sets the login password from the setup link                          |
| `/apps/devharbour/settings`                            | Settings in the desktop main area; `/settings` is the phone page                                  |
| `/api/tailscale` (GET)                                 | Tailscale readiness checks and every route that the host serves or funnels                        |
| `/api/settings/source-refs` (GET, POST)                | Dated branches and tags of the DevHarbour repository for the local-build menu; POST fetches again |
| `/api/settings/image-tags` (GET, POST)                 | Dated published versions of the DevHarbour image for the published-image menu; POST reads again   |
| `/api/workspaces` (POST)                               | Creates a workspace folder below the workspace root                                               |
| `/api/workspaces/clone` (POST)                         | Clones a repository by HTTPS or SSH URL into a workspace                                          |
| `/healthz`                                             | Public production readiness (GET or HEAD)                                                         |
| `/api/containers` (GET)                                | Returns devcontainers and eligible Docker services as JSON                                        |
| `/api/containers/[id]/[action]` (POST)                 | Executes `start`, `stop`, `restart`, or `delete` on a container                                   |
| `/api/presets` (GET)                                   | Returns bootstrap presets from `PRESETS_FILE`                                                     |
| `/api/workspaces` (GET, DELETE)                        | Returns discovered local workspaces or removes a workspace directory with `path` in the body      |
| `/api/bootstrap` (GET)                                 | Returns active bootstrap provider install status, current branch or tag, and version              |
| `/api/bootstrap/providers` (GET)                       | Returns configured bootstrap providers and fallback provider info                                 |
| `/api/bootstrap/run` (POST)                            | Starts a bootstrap run for a preset or custom command                                             |
| `/api/bootstrap/branches` (GET)                        | Returns the refs of the active bootstrap provider repository, as `/api/repos/branches` does       |
| `/api/bootstrap/fetch` (POST)                          | Fetches all remotes of the active bootstrap provider repository and prunes deleted branches       |
| `/api/bootstrap/checkout` (POST)                       | Checks out a local branch, remote branch or tag in the active bootstrap provider repository       |
| `/api/bootstrap/guided` (GET)                          | Returns guided setup support (`devbootstrap api catalog`), the workspace root and the guided runs |
| `/api/bootstrap/guided/describe` (POST)                | Returns `devbootstrap api describe` for a solution and ref, with a folder suggestion              |
| `/api/bootstrap/guided/folder` (GET)                   | Returns whether a folder name below the workspace root is absent, empty, in use or invalid        |
| `/api/bootstrap/guided/plan` (POST)                    | Builds the request on the server and returns the plan of `devbootstrap api plan`                  |
| `/api/bootstrap/guided/runs` (GET, POST)               | Lists the guided runs; POST starts `devbootstrap api apply` for a plan that the server made       |
| `/api/bootstrap/guided/runs/[id]` (GET, DELETE)        | Returns one guided run with its progress; DELETE forgets an ended run and keeps its folder        |
| `/api/bootstrap/guided/runs/[id]/cancel` (POST)        | Sends SIGTERM to a guided run; Dev Bootstrap keeps the files that it wrote                        |
| `/api/bootstrap/guided/runs/[id]/remove-folder` (POST) | Removes the folder of a failed or cancelled guided run                                            |
| `/api/bootstrap/install` (GET, POST)                   | Returns the install checks; POST runs the bundled Dev Bootstrap installer in a terminal session   |
| `/api/repos/branches` (GET)                            | Returns local/remote branches and tags (newest first) and the current ref of a repository         |
| `/api/repos/checkout` (POST)                           | Checks out a local branch, remote branch or tag in a repository path                              |
| `/api/repos/fetch` (POST)                              | Fetches all remotes of a repository path and prunes deleted remote-tracking branches              |
| `/api/repos/pull` (POST)                               | Fast-forwards the current branch of a repository path from its upstream                           |
| `/api/compose/tags` (GET)                              | Registry tags for the selected registry images of a Compose selection                             |
| `/api/compose/remove` (GET, POST)                      | Sandbox removal preview with token; removal keeps volumes, images and shared networks             |
| `/api/devcontainer/build` (POST)                       | Starts a devcontainer build session for a repository                                              |
| `/api/terminal` (WebSocket)                            | PTY terminal sessions via upgrade on the HTTP server                                              |
| `/api/brain` (GET)                                     | Brain endpoint status, grants checked against Docker, recent commands, and activity               |
| `/api/brain/targets/[id]` (GET)                        | Preview of a grant: user, start directory, and reach. Grants nothing                              |
| `/api/brain/grants` (POST, DELETE)                     | Grants one reviewed container run, or revokes every grant                                         |
| `/api/brain/grants/[id]` (DELETE, PATCH)               | Revokes one grant and stops its commands, or extends it by `minutes` from its current end         |
| `/api/brain/grants/[id]/time-request` (DELETE)         | Dismisses Brain's pending request for more time                                                   |
| `/api/brain/executions/[id]` (GET, DELETE)             | Reads retained output from a cursor, or stops the command                                         |
| `/api/brain/executions/[id]` (PATCH)                   | Gives terminal input to the operator (`controller: "operator"`) or back to Brain                  |
| `/api/brain/terminal` (WebSocket)                      | Live output of one Brain command for its drawer tab; operator keys after Take over                |
| `POST /mcp` on `BRAIN_MCP_PORT`                        | MCP endpoint for Brain; bearer token, separate listener                                           |

### Key files

| File                                      | Purpose                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `src/lib/server/auth.ts`                  | Password validation, login throttling, opaque sessions, and cookie helpers                     |
| `src/lib/server/docker.ts`                | Dockerode client singleton                                                                     |
| `src/lib/server/terminal.ts`              | WebSocket PTY server (attaches to Vite dev or production HTTP server)                          |
| `src/lib/server/workspaces.ts`            | Scans `WORKSPACE_ROOT` for task/repo pairs with `.devcontainer`                                |
| `src/lib/server/bootstrap.ts`             | Loads bootstrap providers and resolves the active provider                                     |
| `src/lib/server/bootstrapRuns.ts`         | Tracks bootstrap run sessions in memory                                                        |
| `src/lib/server/devbootstrapApi.ts`       | Runs `devbootstrap api` (catalog, describe, plan) and validates the request input              |
| `src/lib/server/guidedRuns.ts`            | Runs `devbootstrap api apply` as a tracked bootstrap run and reads its events                  |
| `src/lib/server/bootstrapInstall.ts`      | Install checks and the installer session for Dev Bootstrap                                     |
| `src/lib/guidedBootstrap.ts`              | Client-safe types and pure helpers of guided setup                                             |
| `src/lib/guidedSetup.svelte.ts`           | State and actions of one guided setup, shared by the desktop dialog and the mobile screen      |
| `src/lib/server/devcontainerBuilds.ts`    | Tracks active devcontainer build sessions in memory                                            |
| `src/lib/types.ts`                        | Shared interfaces: `ContainerData`, `LocalWorkspaceData`, `BootstrapPreset`, `TerminalSession` |
| `src/lib/portConfig.ts`                   | Port-to-label/icon mapping for known services                                                  |
| `src/lib/serviceTargets.ts`               | Client-safe service identity, viewer hrefs, proxy paths, and embed profiles                    |
| `src/lib/server/serviceGateway.ts`        | Streaming gateway core: auth, origin checks, cookie scoping, redirects, upgrades               |
| `src/lib/server/serviceGatewayRuntime.ts` | Docker/session wiring, opt-in flag, `SERVICE_PROXY_PORTS` policy overrides                     |
| `src/routes/service/+page.server.ts`      | Validated viewer contract; server decides the iframe target from live Docker state             |
| `src/lib/brainTypes.ts`                   | Client-safe Brain access shapes: previews, grants, executions, audit entries                   |
| `src/lib/server/brain/gateway.ts`         | Brain MCP listener: configuration, bearer authentication, request limits                       |
| `src/lib/server/brain/access.ts`          | Brain grant lifecycle: expiry, extension, time requests, revocation, container-run checks      |
| `src/lib/server/brain/autogrant.ts`       | Autogrant: available targets, self-grants to containers and the browser, extension             |
| `src/lib/server/brain/autograntConfig.ts` | Reads the global `brain-autogrant` setting                                                     |
| `src/lib/server/brain/browserGrant.ts`    | Opens a browser grant for the operator route and Autogrant                                     |
| `src/lib/server/brain/executions.ts`      | Brain commands in a Docker exec PTY: output, stdin, input control, verified cancellation       |
| `src/lib/server/brain/viewers.ts`         | Brain terminal viewer protocol: replay, live output, operator input and PTY size               |
| `src/lib/server/brainTerminal.ts`         | WebSocket transport for Brain terminal tabs on the dashboard listener                          |
| `src/lib/components/`                     | UI components (see conventions below)                                                          |
| `src/routes/(desktop)/+layout.server.ts`  | Desktop initial load (shares the loader with mobile)                                           |
| `src/routes/api/containers/+server.ts`    | REST endpoint sharing container discovery with the initial load                                |

### Component conventions

- All components use Svelte 5 runes (`$props`, `$state`, `$derived`, `$effect`) — never legacy `export let` or `$:` reactive statements
- Props are typed via `interface Props` and destructured from `$props()`
- Use `$derived` for computed values, `$derived.by(() => { ... })` for multi-line derivations
- Use `$effect` for side effects; return a cleanup function when needed
- Icons from `lucide-svelte` — import individually (e.g., `import { Play, Square } from 'lucide-svelte'`)
- Container actions call `fetch('/api/containers/{id}/{action}', { method: 'POST' })` then invoke `onRefresh` callback
- Port labels/icons are defined in `src/lib/portConfig.ts` (`PORT_MAP`); unknown ports show as "Port N"
- Keep client components free of direct `$lib/server/` imports.
- Prefer updating the relevant server module or route handler rather than duplicating logic in a component.

### API route conventions

- Export named handlers: `GET`, `POST`, `DELETE`, etc. typed as `RequestHandler`
- Import types from `./$types` (auto-generated by SvelteKit)
- Return responses with `json()` from `@sveltejs/kit`
- Throw errors with `error(statusCode, message)` from `@sveltejs/kit`
- Import the Docker singleton as `import docker from '$lib/server/docker'`
- Container actions are restricted to the allowlist: `start`, `stop`, `restart`, `delete`
- Container IDs are truncated to 12 chars on the client side
- Validate paths that reference the filesystem (e.g., workspace deletion): ensure they start with `WORKSPACE_ROOT + '/'` and normalize them to prevent traversal (e.g., `new URL('file://' + path).pathname`)

```typescript
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, request }) => {
	// Validate input
	if (!valid) throw error(400, 'Invalid input');

	// Perform action
	return json({ success: true });
};
```

## Conventions

- **Dark/light theme**: Managed via `localStorage` key `devcontainer-dashboard-theme`, toggled in `+page.svelte`; support both modes using `dark:` variants
- **No `$lib/server/` imports from client**: Server modules are in `src/lib/server/`, excluded from browser test projects
- **Nord palette only**: Use Nord hex values via Tailwind arbitrary values, no custom theme config. Key colors: `#2e3440` (polar night), `#3b4252` (storm), `#434c5e` (storm), `#4c566a` (storm), `#d8dee9` (snow storm), `#e5e9f0` (snow storm), `#eceff4` (snow storm), `#88c0d0` (frost), `#81a1c1` (frost), `#5e81ac` (frost)
- **Native dependencies**: `node-pty` requires `build-essential python3` (dev) or `python3 make g++` (Alpine production)
- **Container metadata**: Compose projects are grouped by `com.docker.compose.project`, while devcontainers are identified from the `devcontainer.config_file` label or the generated image name. Port publication is not required for devcontainers.

## Testing

Two vitest projects configured in `vite.config.ts`:

- **`client`**: browser-mode tests for `.svelte.{test,spec}.ts` files (uses `vitest-browser-svelte` + Playwright chromium)
- **`server`**: Node environment tests for `.{test,spec}.ts` files (excludes `.svelte.*` files)

Important:

- `expect.requireAssertions` is enabled: every test MUST contain at least one assertion
- E2E tests: Playwright files match `**/*.e2e.{ts,js}`
- Example tests in `src/lib/vitest-examples/` demonstrate both patterns
- When changing server routes, validate the request/response contract with a focused test if one already exists nearby.
- When changing Svelte components, run the Svelte MCP autofixer before finalizing and keep runes syntax consistent.
- `test:deployment` uses Node's test runner with mocked privileged commands and a real temporary Unix socket. It requires no npm dependencies.
- `test:production` exercises the compiled custom server, HTTP login, WebSocket authorization, and PTY output. `SMOKE_BASE_URL` targets a disposable external container.
- `test:gateway` runs disposable HTTP/upgrade regressions against the compiled gateway module in `build/lib/server/serviceGateway.js`; `GATEWAY_MODULE_URL` can point at an isolated transpiled build when project dependencies are unavailable.
- `test:brain` strips the Brain TypeScript modules into a temporary tree (`scripts/tests/brain-harness.mjs`) and runs them against a fake Docker client. It needs Node 22.13+ and no npm dependencies.
- `container-smoke.sh` requires Docker, Node 22, util-linux `script`, and installed project dependencies. It cleans up only its isolated containers, volumes and test resources.

## Svelte MCP Tools

Use the Svelte MCP server for Svelte 5 and SvelteKit documentation:

1. **list-sections**: Call FIRST to discover available documentation sections
2. **get-documentation**: Fetch full docs for relevant sections found above
3. **svelte-autofixer**: MUST run on any Svelte code before finalizing; iterate until no issues remain
4. **playground-link**: Only after user confirms, and NEVER if code was written to project files

## Skills

Project skills live in `.opencode/skills/` and are invoked explicitly:

- **scaffold-feature**: Scaffolds a full vertical-slice feature (types, server module, API route, SSR loader, component, tests) following project conventions. Suggest invoking it with `@scaffold-feature` when asked to add a new feature, dashboard section, or API endpoint with UI.

## Authoritative Sources

- [Specification index](specification/README.md): Product overview and feature behavior
- [src/lib/types.ts](src/lib/types.ts): Shared data models and session state shapes
- [API routes](src/routes/api): Route names, request validation, and response contracts
- [src/server.ts](src/server.ts): Production server entry point and PORT handling

## Documentation

- Update the relevant [specification](specification/README.md) in the same PR as a behavior change. Follow its naming and authoring rules.
- Track work in GitHub issues. Use an [implementation plan](tasks/README.md) only when a temporary, executable handoff is useful.

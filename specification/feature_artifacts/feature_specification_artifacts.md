# Artifacts library and web app runners

Builds on [Desktop app shell and Brain pane](../feature_app_shell/feature_specification_app_shell.md),
[Brain shell access over MCP](../feature_brain_access/feature_specification_brain_access.md)
and [Managed Settings and recreation](../feature_settings/feature_specification_settings.md).

**Proposed** in [#96](https://github.com/axelthas/devharbour/issues/96). Nothing in this
specification is implemented yet. The current artifact behavior is in
[Artifacts](../feature_app_shell/feature_specification_app_shell.md#artifacts).

## Purpose and scope

Developers and QA engineers ask the DevHarbour Agent for a tool and use it at once against
the services that run in their sandboxes and devcontainers. The Artifacts app is the one
place for everything that the Agent makes. A web app artifact runs in the main area, in its
own runner container, and reaches only the services that the operator binds to it. Web apps
travel between DevHarbour installs through Git.

The [interactive mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-135372?version=2)
illustrates the library, the app bar, the Connections map, Git sharing and the install
workflow. Its data is simulated. The requirements below govern production behavior.

## Behavior

### Artifact kinds

DevHarbour has exactly two artifact kinds. Each kind has a fixed contract.

| Kind    | Content                                                                                                | Network                                        | Runs in                                 |
| ------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | --------------------------------------- |
| Page    | One self-contained HTML file with inline CSS and JavaScript                                            | None. The current artifact CSP blocks requests | A sandboxed frame with an opaque origin |
| Web app | A SvelteKit 2 project from the DevHarbour template: Svelte 5, TypeScript, Tailwind CSS 4, adapter-node | Only the services bound to its needs           | Its own runner container                |

- The agent must create artifacts through DevHarbour MCP tools whose schema names the kind
  as `page` or `webapp`. DevHarbour must refuse any other kind.
- A page keeps the current security model of
  [`AgentArtifact.svelte`](../../src/lib/components/AgentArtifact.svelte) and
  [`agentArtifactPreview.ts`](../../src/lib/agentArtifactPreview.ts).
- A web app must start from the DevHarbour template. The template fixes the stack, the
  lockfile, the folder layout and `devharbour.app.json`. Server routes talk to services; the
  browser never connects to a service directly.
- A web app must not add a package that is not in the runner package cache without
  operator approval.

### Library

- The Artifacts app is a DevHarbour app at `/apps/devharbour/artifacts`, beside Agent,
  Editor, Terminal, Activity and Settings in the dock.
- The library lists every artifact of this DevHarbour, from every Agent session, grouped by
  kind. Each entry shows its name, state, version, bound services, source session or Git
  remote, author and last change. Search filters by name, purpose and session. Filters
  select All, Web apps or Pages.
- **New artifact** shows both kind contracts, a brief and, for a web app, the services that
  it should connect to. It opens a new Agent session with that brief.
- **Install from Git** starts the install workflow (see [Install from Git](#install-from-git)).
- Opening an entry opens the artifact in the main area. **Continue in Agent** opens the
  source session, or a new session with the artifact attached.
- Archiving an artifact stops its runner and hides it. Deleting it removes its repository
  and bindings after a preview.

### Storage and versions

- Each artifact is one Git repository under `/dashboard-ai/artifacts/<id>` in the existing
  AI volume. The library is the source of truth. An Agent session links to artifacts; it
  does not own them.
- Every save is a commit. A published web app version is a tag (`v<N>`).
- The operator can open or run an earlier version. Running an earlier version does not
  remove later commits.
- Restart, rebuild and update of DevHarbour must keep the library.

### Web app states

| State    | Meaning                                                                            |
| -------- | ---------------------------------------------------------------------------------- |
| Draft    | The runner serves the working tree with the Vite dev server while the Agent works. |
| Starting | DevHarbour creates the runner, connects networks, installs, builds and waits.      |
| Running  | The runner serves the build of one tagged version.                                 |
| Stopped  | No runner exists. The artifact, its versions and its bindings remain.              |
| Failed   | A start step failed. DevHarbour shows the step, its output and **Try again**.      |

- **Start** shows the real start steps: create the runner, connect networks, install from
  the lockfile with the offline cache, build the version, and wait for the app socket.
- **Publish** tags the current draft, builds it and restarts the runner on that tag.
- **Stop** removes the runner container.
- **Restart** recreates the runner on the same version and bindings.

### Runner containers

- DevHarbour must run each running web app in its own container, named
  `devharbour-app-<slug>` and labeled with the artifact ID.
- Runners use the image `devharbour/app-runner`, versioned with DevHarbour. The image
  contains Node 24, the template package cache and the service clients of the template
  (HTTP, WebSocket, NATS, AMQP 1.0, PostgreSQL and gRPC).
- A runner must not have the Docker socket, DevHarbour credentials, the dashboard session,
  the OpenCode credential or a published port. It runs as a non-root user.
- A runner joins only the Docker networks of its bound services. It joins no other
  network. A network that gives internet egress gives it to the runner also.
- The app listens on a Unix socket in a volume shared with DevHarbour. DevHarbour proxies
  HTTP and WebSocket requests to that socket.

### Needs and bindings

- `devharbour.app.json` in the repository declares the needs of a web app. A need has a
  key, a protocol, an access declaration (`read` or `read-write`), a match hint, and an
  optional secret name. A need can be optional.
- A binding connects one need to one service on this install. Bindings, secret values and
  runner state are stored in DevHarbour and must never be committed or pushed.
- The app reads the address of each need from `DEVHARBOUR_NEED_<KEY>_URL`. DevHarbour
  mounts each secret as a file in the runner. Secrets come from Settings.
- The Connections map shows the needs and the services of this install by Docker network.
  The operator selects a need, then a service with the same protocol. A service with
  another protocol cannot be selected.
- A change to bindings must not change a running runner. **Apply and restart** restarts it
  with the new bindings and networks.
- The access declaration is shown for review. DevHarbour cannot enforce read-only access
  at protocol level. Bind read-only credentials to enforce it.

### Main area and remote access

- A running or draft web app appears in the dock under **Web apps** and opens in the main
  area. Switching apps keeps its frame as for other docked services.
- The app bar shows kind, name, version, state, origin and the controls Connections,
  Versions, Runner logs, Share through Git, Open in a new tab, Continue in Agent, Publish,
  Restart, Stop and Start.
- With local app viewing, a web app is served from its own `.localhost` hostname.
- With Tailscale access on, a web app is served from its own Tailscale HTTPS service port
  on this node, from the existing service port range. Every request needs a dashboard
  session, as for container service origins.
- A web app must never share an origin with the dashboard or with another web app.

### Share through Git

- The operator can add a Git remote to an artifact, for example on GitLab.
- **Push** pushes the commits and the tag of the current version. DevHarbour uses the Git
  credentials of this install, the same as repository clone and fetch.
- Share through Git shows the install URL: the repository URL and the tag.

### Install from Git

1. The operator enters a repository URL and a tag, branch or commit.
2. DevHarbour clones the repository and checks it: `devharbour.app.json` is valid, the
   kind is `webapp`, the template version is supported by the runner image, and every
   locked package is in the package cache. A failed check shows its reason and installs
   nothing.
3. DevHarbour proposes a binding for each need from its match hint. The operator confirms
   or changes each binding on the Connections map.
4. The review lists unbound needs, read-write needs and secrets. A required need without
   a binding blocks the install. An optional need can stay unbound.
5. **Install** adds the artifact to the library in the Stopped state. It does not start
   the runner.

An installed web app changes only when the operator selects another ref.

## Interfaces and constraints

- **Agent tools.** DevHarbour MCP adds tools to create, list, read, save and publish
  artifacts. The schema of the create tool names the kind. The agent context in
  [`agentSessions.ts`](../../src/lib/server/agentSessions.ts) must describe both
  contracts. The current session rules for `artifacts/*` stay valid for pages.
- **Library API.** The dashboard serves the library, versions, bindings, runner control,
  logs, remotes and install through authenticated, same-origin API routes. Mutations
  follow the existing [request policy](../../src/lib/server/requestPolicy.ts).
- **Networks.** Runner network changes use the Docker API, as
  [`networks.ts`](../../src/lib/server/networks.ts) does for devcontainers.
- **Origins.** Local origins follow [Local HTTP](../feature_app_shell/feature_specification_app_shell.md#local-http).
  Remote origins follow the Tailscale service origins of
  [`tailscaleServiceRuntime.ts`](../../src/lib/server/tailscaleServiceRuntime.ts). Both
  must support a Unix socket upstream, as the Editor does for code-server.
- **Trust model.** DevHarbour has one shared operator password. Any operator can run,
  install and stop any web app. An installed web app is code from another person with
  network access to the bound services; the install review is the control.
- **Compatibility.** Pages that exist in session folders must appear in the library after
  the update without loss.

## Out of scope

- Other artifact kinds or web app stacks.
- A catalog or marketplace of shared apps. Sharing is a Git repository URL.
- Automatic update of installed apps.
- Per-user permissions for artifacts.
- Running a web app inside a devcontainer or the DevHarbour container.
- Protocol-level enforcement of read-only access.

## Verification

- Create a page and a web app from two sessions. Both appear in the library with their
  sessions. Each save adds one commit.
- Ask the agent for another kind. The create tool refuses it.
- Start a web app. Inspect the runner: no Docker socket, no DevHarbour or OpenCode
  credential, no published port, a non-root user, and only the networks of bound services.
- Bind a need to another service and apply. The runner restarts on the new network. Before
  apply, the running runner is unchanged.
- Open the app locally and over Tailscale. Each origin differs from the dashboard and from
  other apps. A request without a dashboard session is refused.
- Push a tagged version to a Git remote. Install it on a second DevHarbour, bind its needs
  and start it. Confirm that no binding or secret is in the repository.
- Install a repository with an invalid manifest, an unsupported template version or a
  missing package. Each check fails with its reason and installs nothing.
- Stop a web app. The runner is removed; the artifact, versions and bindings remain.

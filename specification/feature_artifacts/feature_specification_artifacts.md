# Artifacts library and web app runners

Builds on [Desktop app shell and Brain pane](../feature_app_shell/feature_specification_app_shell.md),
[Brain shell access over MCP](../feature_brain_access/feature_specification_brain_access.md)
and [Managed Settings and recreation](../feature_settings/feature_specification_settings.md).

**In progress** in [#96](https://github.com/axelthas/devharbour/issues/96).
The library captures Pages and their versions. Web apps can be created from the template or
staged from Git, reviewed, started and stopped. The local origin smoke uses a disposable
production server. The Tailscale frame uses the existing service-origin allocator and still
needs a live tailnet test. Git sharing pushes one selected revision as an immutable tag.
Updates and rollback use an explicit review and build the candidate before switching.
Edits use a temporary networkless draft runner. The operator can grant Agent access, save
a draft commit and review it for publication. Published runners receive approved secret files through the library’s App secrets panel.
The built-in Agent and authenticated external MCP clients can list and create artifacts,
report status, and save or
requests publication from a granted draft. Published app bindings can be reviewed again.
The Tailscale gateway is verified with a simulated Serve daemon; a live tailnet test and
release registry access are not verified. Draft runners intentionally have no service
bindings or secrets in this implementation. The Agent Page editor still follows
[Artifacts](../feature_app_shell/feature_specification_app_shell.md#artifacts).

## Purpose and scope

Developers and QA engineers ask the DevHarbour Agent for a tool and use it at once against
the services that run in their sandboxes and devcontainers. The Artifacts app is the one
place for everything that the Agent makes. A web app artifact runs in the main area, in its
own runner container, and uses services that the operator binds to it. Web apps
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
- The Page compatibility bridge captures distinct HTML versions observed by the Agent while
  it refreshes the session artifact list. The library imports legacy and offline-session
  Pages on open without rewriting their source files. It cannot recover files overwritten
  before capture. The preview shows the last 100 captured versions.
- The operator can open or run an earlier version. Running an earlier version does not
  remove later commits.
- Restart, rebuild and update of DevHarbour must keep the library.

### Web app states

| State    | Meaning                                                                          |
| -------- | -------------------------------------------------------------------------------- |
| Draft    | A separate draft runner serves the working tree with Vite while the Agent works. |
| Starting | DevHarbour creates the runner, connects networks, installs, builds and waits.    |
| Running  | The runner serves the build of one tagged version.                               |
| Stopped  | No runner exists. The artifact, its versions and its bindings remain.            |
| Failed   | A start step failed. DevHarbour shows the step, its output and **Try again**.    |

- **Start** shows the real start steps: create the runner, connect networks, install from
  the lockfile with the offline cache, build the version, and wait for the app socket.
- **Publish** builds the current draft in isolation before replacing the published runner.
  It creates a tag for the new version and switches the published runner only after the
  build passes. If the replacement cannot start, restore the previous published version.
  Remove the draft runner after a successful switch.
- **Stop** removes the runner container.
- **Restart** recreates the runner on the same version and bindings.

### Runner containers

- DevHarbour must run each running web app in its own container, named
  `devharbour-app-<slug>` and labeled with the artifact ID.
- An app being edited can also have one temporary runner, `devharbour-app-<slug>-draft`.
  It uses the same runner image and serves Vite on a distinct origin. It never replaces
  or rewrites the published build while the Agent edits files. The draft stops after
  30 minutes with no active preview connection or Agent activity. Its working tree remains.
- Preview uses the reviewed local bindings. The operator must explicitly approve use of
  those bindings in the draft runner too. Prefer test services for draft writes.
- Runners use the image `devharbour/app-runner`, versioned with DevHarbour. The image
  contains Node 24, the template package cache and the service clients of the template
  (HTTP, WebSocket, NATS, AMQP 1.0, PostgreSQL and gRPC).
- A runner must not have the Docker socket, DevHarbour credentials, the dashboard session,
  the OpenCode credential or a published port. It runs as a non-root user.
- A runner joins only the Docker networks of its bound services. It joins no other
  network. A network that gives internet egress gives it to the runner also. Membership
  does not restrict access to individual peers on a shared network. The binding review
  must show this reach; use dedicated networks and service credentials where isolation
  is required.
- The app listens on a Unix socket private to the runner. DevHarbour proxies HTTP and
  WebSockets through a fixed Docker exec relay, as it does for the Editor.

### Needs and bindings

- `devharbour.app.json` in the repository declares the needs of a web app. A need has a
  key, a protocol, an access declaration (`read` or `read-write`), a match hint, and an
  optional secret name. A need can be optional.
- The first manifest contract has `kind: "webapp"`, `templateVersion: 1` and a `needs`
  array (empty if the app needs no service). Each entry uses `key`, `protocol`, `access`,
  and optional `matchHint`, `secret` and `optional` fields. Keys and secret names start
  with a lowercase letter and contain up to 64 lowercase letters, digits or underscores.
  Need keys are unique. Unknown fields are rejected. Supported protocol names are `http`,
  `websocket`, `nats`, `amqp` (AMQP 1.0), `postgresql` and `grpc`.
- A binding connects one need to one service on this install. Bindings, secret values and
  runner state are stored in DevHarbour and must never be committed or pushed.
- The app reads the address of each need from `DEVHARBOUR_NEED_<KEY>_URL`. DevHarbour
  mounts each approved secret as a read-only file at `/run/devharbour-secrets/<name>`
  in the published runner. Configure named values under **App secrets** in the library.
  Builds and draft runners receive no secret values.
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
  Its draft and published runners also use separate origins.

### Share through Git

- The operator can add a Git remote to an artifact, for example on GitLab.
- **Push** pushes the commits and the tag of the current version. DevHarbour uses the Git
  credentials of this install, the same as repository clone and fetch.
- Share through Git shows the install URL: the repository URL and the tag.
- Git over HTTPS to the configured marketplace host uses the marketplace access token
  (see [Marketplace](#marketplace)). Other remotes use the Git credentials of this install.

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

### Update an installed web app

- Store the original remote and ref, and the exact installed commit. **Check for updates**
  fetches newer release tags or the tip of the tracked branch. A commit-pinned app stays
  pinned until the operator selects a new ref. A check never runs the fetched code.
- Show the candidate Git revision before the operator applies it. If the manifest has
  changed, repeat the binding and access review. An unchanged manifest needs no new
  binding review. Build the exact revision that the operator reviewed.
- Build the candidate separately and retain the previous version for rollback. A failed
  build keeps the current version. Rollback reuses approved bindings only if they still
  satisfy the selected version and have not been revoked.
- If local changes exist, stop before updating. The operator can replace the local version
  after review or keep it as a fork. Merging local changes is out of scope.

## Interfaces and constraints

- **Agent tools.** Both DevHarbour MCP listeners add tools to create, list, read, save and publish
  artifacts, and query their status and logs. The schema of the create tool names the
  kind. Web app editing uses the existing operator-reviewed MCP shell grant for the draft
  runner, with the draft working tree mounted read-write at `/app`. The grant does not
  cover the published runner or allow the Agent to approve its own bindings. The Agent
  can run checks in the draft runner. The agent context in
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
- A marketplace service or database. The marketplace in [Marketplace](#marketplace) is a
  view of Git forge projects.

- Automatic update and merge of installed apps.
- Runner resource limits and capacity policy for this iteration.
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
- Edit the draft with an approved MCP grant. The published version stays unchanged and
  available on its original origin. Confirm a failed publish keeps that version.
- Check for an update that changes an access declaration. Applying it requires a new review.
  Check an update with the same manifest. It still requires an explicit apply. Confirm
  rollback keeps version history and does not restore revoked permissions.
- Stop a web app. The runner is removed; the artifact, versions and bindings remain.

## Library and app screens

- The library shows one grid of cards for web apps and Pages, sorted by most recent change.
  A segmented control filters by kind, and search matches names, sources and sessions.
- Each card shows a preview. A Page preview renders its latest HTML in an opaque-origin
  sandbox with the artifact CSP. A running web app shows a live, scaled, non-interactive frame.
  A stopped web app shows a placeholder. Previews load only when the card is near the viewport.
- **New** opens one dialog with two tabs: **Web app from template** and **Install from Git**.
  **App secrets** opens a separate dialog from the key button. Neither form takes library space.
- A web app, draft or Page uses one 48 px toolbar: back, name, status, **Published** or
  **Draft**, and the primary action for the current state. Connections and Git actions are icon
  buttons. Git sharing, updates and rollback open in a side panel over the app.

Screenshots from a disposable dashboard: [Library](screenshots/library.jpg),
[New dialog](screenshots/new-dialog.jpg), [Web app](screenshots/webapp.jpg),
[Versions panel](screenshots/versions-panel.jpg) and [Draft](screenshots/draft.jpg).

## Agent access to web app drafts

- `artifact_create` with `kind: webapp` creates the app, starts its draft and returns a
  `target_id`. `artifact_edit` starts an existing draft and returns the same kind of access.
- DevHarbour grants this access without an operator review only after it verifies that the
  container is the draft runner of that app. The draft runner is networkless, runs as a
  non-root user, and has no Docker socket, service bindings or secrets. A runner that needs
  risk acceptance still needs an operator review.
- The grant lasts 240 minutes and ends when the draft stops. The operator can revoke it
  from Brain access at any time.
- `artifact_update` saves new HTML as the next version of an existing Page.
- Published runners never receive automatic access. Publishing, connections, secrets and
  Git actions stay with the operator.

## Deletion and timestamps

- Each card shows when the artifact was created and last updated. The web app versions panel
  and the Page toolbar show the same two times. Times show in the viewer's local time zone.
- A Page's creation time is its first library commit. Its update time is its latest commit.
- A web app records its creation time once. Its update time changes only when the published
  revision or the saved draft changes. Start, stop and binding reviews do not change it.
- The trash button on a web app or Page opens a confirmation dialog. Deleting a web app stops
  its published and draft runners, revokes Agent grants for the draft, removes the draft
  workspace and build volumes, and removes the library folder with every saved version. Git
  remotes keep any copy that the operator pushed.
- Deleting a Page removes every version. DevHarbour records the Page ID so that session
  discovery does not import it again.
- Deletion is an operator action. The Agent tools cannot delete artifacts.

## Web app networks

- Every draft and published runner joins `devharbour-apps`, a bridge network that DevHarbour
  creates and that has outbound internet access. Drafts are no longer networkless.
- Each app keeps a local list of extra Docker networks. Both runners join them: at start, and at
  once when a runner is already running. The list stays on this install and is not pushed to Git.
- Apps can join local `bridge`, `macvlan` and `ipvlan` networks. `host`, `none` and the default `bridge` network are refused.
- The **Networks** panel in the web app view lists the networks and connects or disconnects
  them. The Agent tools `artifact_networks`, `artifact_connect_network` and
  `artifact_disconnect_network` do the same. DevHarbour logs each change.
- gRPC and NATS reach sibling services by their container or service names. Multicast works
  between containers on one bridge network. The template helper
  `src/lib/server/multicast.ts` picks the interface on the subnet of the chosen network,
  because a runner on several networks otherwise sends multicast through its first network.
- DevHarbour runs on the host network, so an app can reach host ports that listen on all
  interfaces. Service bindings and secrets stay operator-only and published-runner-only.

## Descriptions

- Each web app and each Page has an optional description of up to 280 characters: what it
  is for and when to use it. Library cards show it. A card without one says so.
- The operator edits the description from the Versions and sharing panel of a web app or
  from the header of a Page. Search matches the description.
- The description is library state. It never enters the Page history. For a web app,
  publishing copies it to the forge project. `devharbour.app.json` accepts an optional
  `description`; installs use it when the operator gives no other description. It never
  changes access, so it does not require a binding review.

## Marketplace

The [marketplace mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-138372?version=1)
illustrates the views and flows with simulated data. The requirements below govern
production behavior.

### Source

- The Artifacts app has a **Library** and a **Marketplace** view. The Marketplace view is
  `?view=marketplace` and reads the forge only when it opens.
- The operator configures one source: provider (GitLab), host, **Browse from** group,
  **Publish to** group, discovery topic (default `devharbour-artifact`) and a GitLab sign-in.
  **Publish to** must be **Browse from** or a group below it, so
  the operator's own artifacts are listed. Example for Tern: browse `TernDev/sandbox`,
  publish to `TernDev/sandbox/<person>`.
- The source, the OAuth grant and the token are stored below the artifact root in `.marketplace/`, with mode 0600. Reads report only the sign-in method and the GitLab account name. The API refuses redirects. Git receives
  the credential only for HTTPS remotes on the configured host, through Git configuration
  environment variables and not through command arguments.

### GitLab sign-in

Every DevHarbour has one dedicated owner, so DevHarbour acts as the GitLab account of that owner.

- **Connect to GitLab** is the default. The owner creates one OAuth application in GitLab
  (user settings, Applications) with the redirect URI that the source dialog shows,
  **Confidential** cleared and the `api` scope, and saves its application ID in the source.
  The redirect URI is `<origin>/api/artifacts/marketplace/oauth/callback`. `ORIGIN` sets the
  origin when it is set; otherwise the request origin is used.
- DevHarbour is a public client: authorization code with PKCE (S256), no client secret.
  The state is random, single use, kept in process memory and valid for ten minutes. A
  restart drops pending sign-ins.
- The callback route is public, because the SameSite=Strict session cookie is not sent on the
  redirect from GitLab. It accepts only a state that this process issued. It answers with a
  page that navigates to the marketplace from the DevHarbour origin, so that navigation
  carries the session cookie. The page sends no referrer.
- The `api` scope covers the REST API and Git over HTTPS. The API receives the access token
  as `Authorization: Bearer`; Git receives it with the `oauth2` user name.
- DevHarbour refreshes the access token five minutes before it expires, one refresh at a
  time, and stores the rotated refresh token. When GitLab refuses the refresh token,
  DevHarbour removes the grant and asks the owner to connect again.
- A change of host or application ID removes the grant. **Disconnect** removes the grant and
  asks GitLab to revoke the access token.
- A personal access token with the `api` scope stays available under **Use an access token
  instead**, for instances without an OAuth application. When both exist, the OAuth grant is
  used.

### Listing

- A project is listed when it is below **Browse from** (subgroups included), the token can
  read it, it has the discovery topic, it has a `vN` tag, and `devharbour.app.json` at the
  highest `vN` tag is a valid web app manifest. The topic makes a project discoverable; the
  manifest decides whether it is installable. Other projects count as skipped.
- One card is one artifact family: the original and its listed forks at any depth, grouped
  by the forge fork relationship. A fork whose source is not listed starts its own family.
- A card shows the name, the description, the owner (the first group below **Browse
  from**), the tag and the number of variants. It shows **Yours** for the operator's own
  projects and **Installed** for listings in this library.
- The detail panel lists the variants in lineage order. The selected variant shows its
  description, needs, repository, tag, commit and date. Results are cached for one minute;
  **Rescan** reads the forge again.

### Install and remix

- **Install** accepts only a project in the current listing. It stages the listed tag and
  continues with [Install from Git](#install-from-git). The app records the listing as its
  origin.
- **Remix** forks the listing into **Publish to**, removes the discovery topic from the
  fork, and stages the fork at the listed tag for the same install review. The original
  stays unchanged. The fork becomes a listed variant only when the operator publishes it.
- An app installed from a colleague cannot be published directly. The operator remixes it.

### Publish

- **Publish to marketplace** requires a description of at least 20 characters. It checks
  the installed revision against the runner template, then:
  1. reuses the app's project, or an empty project at the chosen path from an earlier
     attempt, or creates the project in **Publish to** (internal or private);
  2. selects the tag that already names the revision, or the next free `vN` tag;
  3. pushes the tag, and `main` when the project is empty, without force;
  4. sets the project description and adds the discovery topic.
- Each step is safe to repeat. A failed push names the project and keeps it; a retry
  reuses it. Bindings, App secrets, runner state and drafts are never pushed.

### Marketplace verification

- Configure the Tern source and connect to GitLab. Confirm the account name in the source
  dialog. Publish a web app from the library and confirm the project, the tag, the
  description and the topic in GitLab.
- Publish again more than two hours after connecting. Confirm that the push succeeds after
  a token refresh.
- Disconnect. Confirm that the application no longer has access in GitLab (user settings,
  Applications, Authorized applications).
- From a second DevHarbour with another person's token, install that tag. Confirm the
  install review, the Stopped state and the origin.
- Remix it, publish the fork, and confirm that it appears as a variant of the original.
- Make the push fail (for example with a read-only token), then retry with a valid token.
  Confirm that no second project exists.

## Library and marketplace iteration

- App and Page cards open the selected artifact in the embedded DevHarbour view. The Open button for a running app or Page opens it in a new browser tab; a stopped app offers Start instead.
- Installed variants are grouped only by recorded GitLab project and fork identities. A card dropdown selects the specific install; each install retains separate bindings and can run independently.
- The Details drawer slides over a dimmed main area. It has one description editor, preview replacement, marketplace publication and links to version controls. Arbitrary Git destination publication is not offered.
- New web apps include a default 16:10 `preview.png` in their repository. MCP creation instructs the Agent to replace it with a representative 1280 × 800 PNG and write the manifest description. PNG previews are limited to 2 MB and 4096 × 4096 pixels. Older artifacts get the bundled fallback. The operator can upload a PNG in Details.
- The marketplace serves the preview from the exact listed commit without running code. Publishing prepares a metadata commit containing the saved description and PNG, without changing the installed or running revision. GitLab only receives a token for the configured host.
- Pages use `devharbour.page.json` with `kind: page`, `templateVersion: 1` and an optional description, plus `index.html` and `preview.png`. Page HTML opens in an opaque sandbox. Marketplace install copies a bounded pinned Page without executing it.

## Card images and marketplace cache

- The library shows the completed marketplace tag instead of Publish when the installed app revision, description and card image match its last publication. Saving a draft alone does not enable Publish. DevHarbour checks the local tag and publication ref without querying GitLab and rejects duplicate publish requests.

- Details offers three ways to set the card image: upload any browser-readable image, capture the embedded running app or Page with the browser's tab capture, or ask Brimi. The browser crops the image to 16:10 and stores a PNG under 480 KB, inside the dashboard request limit.
- The MCP tool `artifact_set_preview` sets the card image of a web app or Page from a base64 PNG of at most 700 KB. It does not change app code; the next publication includes it.
- The marketplace listing is saved and reused until the operator selects Rescan. Actions that change the forge from this install clear it once. Card images are cached per project and commit.
- GitLab API redirects are followed only on the configured host and API path. An old path of a renamed project is reported with the current project path.

- GitLab requires unique project names and paths within the publish namespace. If GitLab rejects only the default display name as taken, DevHarbour retries once with the requested path appended to the display name. If both names are taken, or an explicit name is taken, the publish form asks the operator to choose another GitLab project name. A path conflict does not trigger a retry and asks for a different path.

- Before publishing a new project, DevHarbour shows the normalized GitLab path and display name. The operator can enter a different GitLab project name without changing the artifact title or project path. After publication, DevHarbour shows the name of the GitLab project it used. It removes apostrophes and other unsupported characters from the project name. Paths use lowercase ASCII letters and digits with single hyphens between words. Normalization does not rename the local artifact or any existing GitLab project.

### GitLab source backup

A local Page or web app can be backed up without publishing a Marketplace version.
The Library shows **Local only** until the first successful push and **Unpushed changes**
when the latest saved commit differs from the last successful push. Installed artifacts are
not eligible for this action. The sync indicator reflects DevHarbour's last push, not live
changes made in GitLab.

1. Connect GitLab in Artifacts → Marketplace using the existing OAuth or token setup.
2. Create a disposable local Page or web app and save at least two revisions.
3. In the Library, select **Back up**. Review the project destination and visibility.
4. Select **Push saved history**. Verify that the new GitLab project's `main` includes both
   revisions and has only the `devharbour-artifact-source` topic. Rescan Marketplace and
   verify that it does not list the source project.
5. Save another revision. Verify **Unpushed changes**, then push it to the same project.

A failed push does not remove the local history. If DevHarbour already created the project,
the next push uses that recorded project. If the remote branch diverges, DevHarbour reports the
failure and does not force-push. Runner bindings, stored credentials and unsaved edits are not
part of the push. Do not commit credentials into the artifact itself.

# Artifacts library and web app runners

Builds on [Desktop app shell and Brain pane](../feature_app_shell/feature_specification_app_shell.md),
[Brain shell access over MCP](../feature_brain_access/feature_specification_brain_access.md)
and [Managed Settings and recreation](../feature_settings/feature_specification_settings.md).

**In progress** in [#96](https://github.com/axelthas/devharbour/issues/96).
The library captures Pages and their versions. Web apps can be created from the template or
staged from Git, reviewed, started and stopped. The local origin smoke uses a disposable
production server. The Tailscale frame uses the existing service-origin allocator and still
needs a live tailnet test. Git sharing pushes one selected revision as an immutable tag.
Run starts the selected version directly when it can reuse the current approved service bindings. Each version has its own runner. Versions of one artifact can run at the same time, and a running version keeps its state while the operator views another version.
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

### Working-copy editor and agent activity

- Pages and web apps show the same release lane: **Changes**, **Commits**, **Versions**, and **Marketplace**.
  Working-copy changes are not tagged or published. Web apps can start an isolated preview on demand;
  this does not create a separate user-facing draft stage. The existing runner and volume isolation still apply.
- The editor puts Brimi chat and activity beside the preview. A conversation is bound to one artifact.
  The private editor tool may read or stage one Page, or work in that web app's verified runner.
  It cannot commit, publish, grant access to other artifacts, or use the local shell. A stopped or failed turn
  leaves existing working changes intact. **Stop** interrupts Brimi and requests the end of its active commands.
- The Library shows opened agent grants and work that needs review. **In progress** filters the list to those
  entries. External MCP activity opens in the editor, not in a separate chat. `artifact_edit` accepts an optional
  overall goal and reported agent name. The Brain timeline shows live intent, command-level goals, output and
  access controls. It does not claim to know an external agent's identity when none is reported. An external Page edit can report its name and goal with `artifact_update`; the editor records the completed staging action.
- An installed Marketplace copy is editable when GitLab reports contributor access (Developer or
  higher) on its origin project on the configured host. The server decides this; the UI does not
  guess from names. **Connect to GitLab** links such a copy to its origin project before the first
  push. A Page gets a merge commit on top of the origin branch. A web app uses the default branch
  when its local history includes the branch tip. Otherwise, it can push to a per-install working
  branch in the same project if GitLab still confirms the installed release and the local commit
  descends from it. DevHarbour does not move the default branch or an existing tag in this case.
  An installed release is shown separately from a synced working branch.
  A Marketplace install records the release tag separately from the source link. A new source link
  does not hide the installed version, and subsequent local changes are not marked as published.
- Other installed Marketplace copies without a linked working project are read-only. **Fork to edit** starts a
  reviewed GitLab fork in the selected namespace without changing the installed copy. **Request merge
  upstream** is shown only when GitLab reports contributor access on the upstream project.
- The Marketplace installs a variant, not a version. A variant is one GitLab project: the original or a listed fork. The install holds the repository of that project. It opens at the newest verified version. The operator runs the other versions of a web app from its Versions tab (see [Run a web app version](#run-a-web-app-version)). A Page install holds the newest verified version only.
- The Marketplace drawer lists every verified version of a variant, newest first (at most 20). A version is verified when its version tag and its `marketplace/` marker point to the same commit. Each version shows its tag, commit and date. The list is information only and has no Install action.
- The Library holds one install of each variant. When the Library holds the variant, the drawer shows **Open** instead of **Install** and marks the variant **In Library**. The server refuses a second install of the variant; fork it for a second copy. Copies of different versions of one project from earlier installs stay in the Library and keep their version labels.
- The card image of a web app is `/app/preview.png` in the working copy. Capture or upload puts it there as an uncommitted change, so it follows Changes, Commits, Versions and Marketplace like any other file. The published revision does not change. An older local card image override is removed when a new image is set.
- A version view shows only the version, its commit and its Marketplace state. The workflow lane appears only in a branch view.
- Each running version and each branch has its own container. **Stop** on a version view stops the runner of that version. **Pause** on a branch view stops the container of that branch. The branch keeps its files and commits.
- The workflow lane highlights the stage of the current working copy or commit. It states the next action and keeps earlier saved and published versions visible without implying that new work is published. If the working copy has not been checked, it asks the operator to check it.
- Review the working preview before committing or discarding. Both actions reject a stale working revision.
  Discarding a web app also requires ending agent access first. Saving a version and publishing a saved version
  are separate operator actions. Managed commands cannot start during a working-copy snapshot or release action.
- The work and tracked review marker survive restart. Chat is stored by OpenCode. Detailed command output
  and grant events still follow Brain's bounded, in-memory retention.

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

### Mobile library and viewer

- The Artifacts tab lists installed web apps and Pages. Workspaces remains available in the Containers section and keeps its existing links.
- Running cards show the installed preview image and identify the exact version or branch. The phone does not open additional app frames to draw previews.
- The library starts the approved revision, an installed tag, or an existing branch. Starting a branch does not create a working copy. Service connection changes still require the desktop review.
- **Marketplace** uses the host's configured GitLab source and shows families and variants. The phone can browse, search, rescan and install Pages and web apps. Apps with service requirements use the same staged revision and binding validation as desktop, and install stopped. Source configuration, GitLab sign-in, forking and publishing stay on desktop.
- The viewer uses the existing isolated runner frame or sandboxed Page endpoint. Opening a viewer link does not start a runner.
- The viewer and Home Screen launcher reserve the top and side device safe areas. The app surface extends to the bottom of the visible viewport, behind the Home indicator. The viewer reserves no space for a header, tab bar or Harbour bar. Keep fixed controls inside the app clear of system gestures. The floating **Artifact controls** button opens the controls sheet without resizing or reloading the frame.
- The controls sheet can switch running artifacts, select a version or branch, reload, or return to the library. The switcher keeps a bounded number of frames loaded. Swipe up on a runner card or select **Stop** to review a stop. A confirmed stop affects only that runner. Leaving the viewer does not stop a runner.
- On browsers that support it, the controls sheet offers native fullscreen. The normal viewer remains usable without that API. The desktop canvas renders a web app at 1024 pixels and fits it to the phone width. The canvas choice is stored per app on this device.

### Home Screen launch

- Each installed web app has a stable `/artifact-app/<id>/` page and its own standalone manifest identity, scope, start URL and app name. The shortcut uses the DevHarbour icon. A Home Screen launch does not install a DevHarbour Marketplace release, expose a draft, or change the selected version.
- **Copy app link** in the mobile library, mobile viewer and desktop Inspector copies the stable launch URL without opening a new tab. If clipboard access fails, it shows a selectable URL. On iPhone or iPad the operator pastes the link into Safari over HTTPS and uses **Share → Add to Home Screen → Open as Web App → Add**. The phone or tablet must be able to reach the dashboard and its isolated app origin. The OS controls its own status bar and Home indicator.
- The standalone launcher paints behind the iOS status bar and Home indicator. Keep important app controls clear of the system overlays. The dashboard also requests a translucent status bar at launch. Its safe area paints the dashboard colour except when a web app viewer supplies its own. An existing Home Screen shortcut may need to be added again for iOS to pick up the launch setting.
- To set a Home Screen icon, include a 180 × 180 PNG named `apple-touch-icon.png` at the root of the selected app release (256 KiB maximum). If it is missing or invalid, DevHarbour generates an initials icon. Safari uses the same app-specific PNG as the manifest. Re-add an existing shortcut if iOS keeps the old icon.
- An app can declare the colour for the viewer's status area in a root `theme-color.txt` file containing one `#RRGGBB` value. The viewer reads the running release or saved branch revision and keeps content clear of the iOS status area. Native fullscreen, where supported, extends the frame to the top. Other dashboard routes keep the dashboard colour.
- The installed app shows no dashboard controls. It uses the existing sandboxed runner frame and preserves dashboard authentication. Expired sessions show sign-in in the same scope; the app manifest and metadata stay private. The launcher checks the selected runner on return to the foreground and keeps an unchanged frame loaded.
- Opening a launcher does not start a runner. For a stopped app, **Start app** sends an authenticated request for the selected approved commit. The server rejects a stale selection and does not bypass service review. Updating the selected release does not require reinstalling the Home Screen shortcut.

### Storage and versions

- Each artifact is one Git repository under `/dashboard-ai/artifacts/<id>` in the existing
  AI volume. The library is the source of truth. An Agent session links to artifacts; it
  does not own them.
- Working-copy edits do not create commits. Saving a version tags a committed revision. Publishing adds the matching Marketplace marker.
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
| Running  | A runner serves the build of this version. Other versions can run too.           |
| Stopped  | This version has no runner. The artifact, its versions and its bindings remain.  |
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

- DevHarbour must run each running version of a web app in its own container, named
  `devharbour-app-<slug>-<commit>` and labeled with the artifact ID.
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

### Run a web app version

- **Versions** lists the artifact's saved tags and verified Marketplace versions. Each row shows the
  tag, the state of its runner (**Running** or **Stopped**), the commit, the date and the listing
  state. The row of the version in the preview is highlighted and marked **Viewing**.
- Each version has its own runner. **Run** starts the runner of a stopped version and views it.
  The runners of the other versions keep running.
- **View** shows a running version in the preview. It does not build or restart: the runner and
  its state are the ones the operator left.
- The editor keeps one loaded preview for each running version and each running branch. View and
  the tabs of the strip show another loaded preview at once. They do not reload a preview, so each
  page keeps its state while its container runs.
- **Stop** on a row removes the runner of that version only. The toolbar **Stop** applies to the
  viewed version. Stop clears the state of that runner. Deleting the artifact stops every runner.
- After the viewed version changes, reload the Published preview for that commit. Keep the working
  copy and other editor panes open. The Published badge and Versions tab identify the same viewed
  release. Align the row actions on the right, even when version details wrap.
- **Run** starts a version without a second confirmation when its service requirements match the
  current approved bindings, even if this version has never run here. If the requirements differ,
  stay in the Inspector and offer **Review service connections** as a separate action. Do not apply
  new bindings or restore old permissions automatically.
- Service connections and networks belong to the artifact. When a review applies new bindings,
  remove the runners of the other versions, so that no runner keeps the earlier service access.
- Publish, update and rollback replace the runner of the viewed version, as before.
- Fetch remote versions by verified tag. Check that the fetched commit matches the listed tag.
  A changed tag requires a rescan.
- Build the candidate separately. Keep every running version if the build or start fails. Preserve the working copy, its base revision and all edits.
  An active working copy stays running; a paused working copy can reopen on its own revision.
- When GitLab is unavailable, show locally known versions and report that the Marketplace list could
  not be loaded. **Refresh versions** rescans the Marketplace without changing the runner.

### Resizable side panes

- The Brimi pane and the Inspector have a drag handle on the edge next to the preview. The
  operator drags the handle to set the pane width.
- A pane is 280 px wide at minimum. The preview keeps 320 px at minimum.
- The handle is a window splitter: the arrow keys move the edge in steps of 16 px, and Home or a
  double-click restores the default width of 384 px.
- The browser stores the two widths. They apply to all artifacts and stay after a reload.
- The rows of the Versions tab wrap their actions to a second line, so the content fits the
  minimum width without a horizontal scroll.
- When the editor is narrow, the panes stack and the handles are hidden.

### Web app branches

- The editor has one strip of tabs: one tab for each running version and one tab for each branch.
  There is no Published / Working copy switch. A version tab is read only.
- A branch is a working copy of one version. **New branch** and **Branch from** take a version and
  a name of lowercase letters, digits and hyphens (40 characters maximum). An app without a
  version starts its first branch from its current revision.
- Each branch has its own container, its own workspace volume and its own Brimi conversation.
  Several branches run at the same time. There is no limit.
- Commit, Discard, Brimi and the release steps exist only in a branch view. Agent access is given
  for one branch.
- **Save version** merges the branch into the default branch of the GitLab project and tags the
  result with the next version number. Version numbers follow the save order.
- If the default branch changed the same files, the version is not saved. The operator selects one
  of these options:
  - **Overwrite**: create a merge commit that keeps the files of the branch. The history of the
    default branch stays. DevHarbour does not force push.
  - **Resolve on GitLab**: push the branch as `devharbour/<name>` and open a merge request.
  - **Cancel**: change nothing.
- A branch stays after its version is saved. The operator deletes it in the Versions tab. Delete
  removes the container, the workspace and the commits that are not in a version.
- The Versions tab shows each branch below the version that it starts from.
- A working copy from an earlier release becomes the branch `working-copy`.

### Open a branch in an editor

![Open with menu of a running web app branch, and the branch in the Editor](mockups/open-branch-with.svg)

- The header of a running branch of an editable web app has **Open with**. Each choice opens
  `/app` in the draft runner of that branch:
  - **Editor** opens `/containers/<runner>/editor`. code-server runs in the draft runner as
    `node`, the runner user. See the [Editor](../feature_editor/feature_specification_editor.md).
  - **VS Code** is a `vscode://` link that attaches local VS Code to the draft runner, over
    SSH when `VSCODE_SSH_HOST` is set.
  - **vscode.dev** appears only when the `vscode-dev` setting is on. It opens the
    [vscode.dev tunnel](../feature_vscode_dev/feature_specification_vscode_dev.md) page of the
    draft runner. The tunnel needs the internet network of the app.
- A version tab, a paused branch and a read-only install have no **Open with**.
- An editor writes only the branch working tree. **Commit changes**, **Discard** and the release
  steps stay the review point. A published version does not change.
- A draft runner mounts the editor runtime volume read-only at `/opt/devharbour/editor`. The
  workspace stays its only writable mount. A runner that started before this mount refuses an
  editor until the operator pauses and resumes the branch.
- The server resolves an editor target from live Docker state. It accepts a web app container
  only when its role is `draft`, the app record names that exact runner, Docker confirms the
  ownership labels, the branch is running and the operator can edit the app. Published runners
  and helper containers are refused.
- An editor keeps a branch active: its process counts as activity of the draft runner. code-server
  stops after its idle time; then the draft idle time applies.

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
- Run installed and first-time versions with unchanged access declarations directly. For changed
  access declarations, stay in the Inspector and offer a separate connections review. Confirm switching keeps history and does not restore revoked permissions.
- Stop a web app version. Its runner is removed; the other running versions, the artifact, its versions and bindings remain.
- Create two branches from different versions. Each preview shows its base version. Delete one branch: its container is removed and the other branch remains.
- Open a running branch with **Open with > Editor**. Edit a file and confirm that the branch view shows it as an uncommitted change and the published version is unchanged. Open a published runner with `POST /api/editor`; it is refused.
- Merge a branch (`branchMerge.test.ts`): fast-forward, clean merge, conflict report and overwrite that keeps history.
- Run two versions of one web app. Both runners serve at the same time. View the first version again and confirm that its runner was not restarted. Confirm that its preview page was not reloaded.

## Library and app screens

- The library shows one grid of cards for web apps and Pages, sorted by most recent change.
  A segmented control filters by kind, and search matches names, sources and sessions.
- Each card shows a preview. A Page preview renders its latest HTML in an opaque-origin
  sandbox with the artifact CSP. A running web app shows a live, scaled, non-interactive frame.
  A stopped web app shows a placeholder. Previews load only when the card is near the viewport.
- **New** opens one dialog with two tabs: **Web app from template** and **Install from Git**.
  **App secrets** opens a separate dialog from the key button. Neither form takes library space.
- Each Library card shows a thumbnail, a short description, the runtime state (web apps),
  the version and listing state, the source state and the last update. The card has no Details
  drawer. Select the image or name to open the artifact. Select the source state to open its
  Inspector on **Details**. The card menu lists the versions of the artifact with the state of each runner, and marks the viewed version. Installs of the same project share one row for each version. Select a version there before opening it or starting its runner. A fork is a separate install and shows its fork name in the menu.
- The editor toolbar keeps the current revision and its workflow actions. **Artifact Inspector**
  opens one docked panel without covering the preview. At narrow widths it stacks below the
  preview. **Details** contains the card image, description, source actions, timestamps and Delete.
  **Versions** shows saved and available version tags with View, Run and Stop actions for web apps. Save and publish controls follow the list. It has no
  raw source-ref update or commit rollback controls. Selecting a version tag in the Published summary or the release workflow
  opens **Versions** and highlights the corresponding tag when present.
- **Networks**, available only for web apps, contains Docker networks and the service connection
  review. Agent access review is in the Brimi pane header. The Marketplace listing drawer is unchanged.
- Select **Upload image**, **Capture preview** or **Ask Brimi** in **Details** for an editable artifact.
  Capture uses the current preview, with browser approval to share this tab. A stopped web app offers
  upload without capture. For a web app, capture and upload add an uncommitted image to the working copy.

## Agent access to web app drafts

- `artifact_create` with `kind: webapp` creates the app, starts its draft and returns a
  `target_id`. `artifact_edit` starts an existing draft and returns the same kind of access.
- DevHarbour grants this access without an operator review only after it verifies that the
  container is the draft runner of that app. The draft runner is networkless, runs as a
  non-root user, and has no Docker socket, service bindings or secrets. A runner that needs
  risk acceptance still needs an operator review.
- The grant lasts 240 minutes and ends when the draft stops. The operator can revoke it
  from Brain access at any time.
- `artifact_update` replaces the uncommitted HTML of an editable Page. The Library links to the
  working preview. The operator explicitly commits the reviewed revision; review again if an
  agent replaced it. The latest committed view and existing Marketplace release do not change
  during staging. Saving or publishing a version waits for Page changes to be committed.
- A working copy persists across restarts. After the first staged edit, legacy scratch imports
  no longer write to that Page. An installed Page with no linked working project must be forked
  before staging changes.
- Published runners never receive automatic access. Publishing, connections, secrets and
  Git actions stay with the operator.

## Deletion and timestamps

- Each Library card shows the last update date. **Details** shows creation and update times in
  the viewer's local time zone.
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

- Draft and published runners join `devharbour-apps` by default. DevHarbour creates this bridge
  for outbound internet access. In **Inspector → Networks**, the operator can disconnect or
  reconnect the bridge for the entire app. Another attached network is required before disconnecting.
  The setting changes running containers and persists when DevHarbour recreates them. It is local
  to this install and does not prevent internet access through other networks.
- Each app keeps a local list of extra Docker networks. Both runners join them: at start, and at
  once when a runner is already running. The list stays on this install and is not pushed to Git.
- Apps can join local `bridge`, `macvlan` and `ipvlan` networks. `host`, `none` and the default `bridge` network are refused.
- The **Networks** section in the Inspector lists the networks and connects or disconnects them.
  The Agent tools `artifact_networks`, `artifact_connect_network` and `artifact_disconnect_network`
  can list networks and change extra attachments. Only the operator can change the managed bridge.
  DevHarbour logs each change.
- gRPC and NATS reach sibling services by their container or service names. Multicast works
  between containers on one bridge network. The template helper
  `src/lib/server/multicast.ts` picks the interface on the subnet of the chosen network,
  so the app does not depend on Docker interface order. If a receiver cannot select its interface,
  disconnect the managed bridge and leave only the multicast network attached when possible.
- DevHarbour runs on the host network, so an app can reach host ports that listen on all
  interfaces. Service bindings and secrets stay operator-only and published-runner-only.

## Descriptions

- Each web app and each Page has an optional description of up to 280 characters: what it
  is for and when to use it. Library cards show it. A card without one says so.
- The operator edits the description from **Details** in the Inspector. Search matches the description.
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

### Listing, installing and forking

- One Marketplace card is one artifact family: the original and its listed forks, grouped by GitLab fork relationships. A fork whose parent is not listed starts its own family.
- A card shows the name, owner, highest published version and variant count. The details show the exact commit, runtime needs, and GitLab project.
- **Install** takes the variant, not a version. The install form sends no version. It stages the newest verified version at the commit from the listing. It records that project as the origin and does not give the install permission to publish to it. A Page or web app with no requested services is added to the Library in one step. A web app that requests services opens binding review. Installation does not start the runner.
- **Fork** is available whether you own the project or have installed it. Choose a name, project path and GitLab namespace inside Browse from. DevHarbour creates a native GitLab fork and checks out a separate working branch at the listed commit. It preserves history and leaves all upstream branches and tags unchanged. The fork has its own Library entry and service bindings. It stays unlisted until explicitly published. Request merge upstream targets the immediate parent without requiring publication.
- The Marketplace uses `preview.png` from the tagged commit, or the default image. Save version includes the selected Library card image. A metadata-only commit can carry the image on the version tag without changing the working branch or a running app. A new image needs a new version.
- The listing is reused until **Rescan** or an operation from this install invalidates it. Previews are cached per project and commit.
- **Back up** shows the normalized project path and display name before creating a project. When GitLab reports a conflict on the default display name, DevHarbour retries with a disambiguated name. A project path conflict asks the operator to choose a different path.

### One GitLab repository per artifact

A GitLab-backed artifact uses one project for its working branch, saved versions, and
Marketplace releases. The Library shows **Local only** before the first successful push and
**Unpushed changes** after another commit. **Synced** reports what DevHarbour last pushed;
it does not poll for changes on GitLab.

1. Connect GitLab in **Artifacts → Marketplace**. Create a disposable Page or web app.
2. Commit changes. Agents can supply `commit_message` (subject and optional body) to
   `artifact_save` for web apps, or `artifact_update` followed by an explicit operator commit for Pages. The tool still uses the
   existing file and draft-access checks. A commit does not create a version or list it.
3. In **Library**, select **Back up**, review the project and visibility, then push. This
   uploads the working history and sets the configured artifact topic (default
   `devharbour-artifact`). It does not list the project. Backups never force-push.
4. Open the artifact details. Select **Save version**. DevHarbour pushes the latest
   committed revision if necessary and tags it `v1` in the same project. Rescan Marketplace
   and verify the artifact is still absent.
5. Select **Publish v1**. DevHarbour tags the same commit `marketplace/v1`. Save `v2`
   without publishing it and verify Marketplace still lists `v1`. The Marketplace reads
   the manifest and installs by commit SHA, not by a moving branch head.
6. Fork a listed project. DevHarbour loads the fork's working branch with history and
   provides a GitLab link for requesting a merge upstream. The fork does not appear in
   Marketplace until its own version is published. A marker generated for another project
   is not a publication for the fork.

Marketplace requires both tags at the same commit. It does not grant or restrict GitLab
access. Anyone who can read the project can read its working history. Protect `v*` and
`marketplace/*` on GitLab if operators should not be able to move or delete them.
DevHarbour never replaces a conflicting release tag.

Existing source links from the first trial remain usable. On first publish, the old
`devharbour-artifact-source` topic is replaced with the configured artifact topic. Old
Marketplace projects with version tags only are not listed under the new rule. To relist
an old non-fork project deliberately, add `marketplace/vN` at the same commit as its `vN`
tag. Projects that use a separate legacy release repo are not consolidated automatically.

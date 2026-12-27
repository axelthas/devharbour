# Desktop app shell and Brain pane

Builds on [Service identity and launch](../feature_service_identity/feature_specification_service_identity.md).

## Purpose and scope

Operators can open container web services in the desktop dashboard instead of
opening a browser tab for each service. The left dock switches the main area
between Home and open services. The Brain pane on the right and the terminal
bar at the bottom remain available while the operator switches.

The [interactive mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-127532?version=2)
illustrates the layout. Activity, app screens, and shell output in the mockup
are simulated. The requirements below govern production behavior.

## Behavior

### Home and service launch

- Home must retain the existing status, devcontainer, local workspace,
  Bootstrap, Docker Services, and operator controls. Returning Home must not
  reload open services or reset the Home scroll position within the session.
- **Active Devcontainers** shows one row for each devcontainer. It has no grid
  view and no view selector.
- The shell must use the server-resolved display name, icon, and identity from
  [Service identity and launch](../feature_service_identity/feature_specification_service_identity.md).
  Opening a compatible service from its existing service controls must select
  it in the main area and add or select its dock entry. Group entries by their
  owning container. Do not add an entry merely because a service was discovered.
- The dock must show the built-in apps at the top, in this order: Home, Brimi,
  Terminal, Editor, Artifacts and Activity. They do not scroll. Below them, one
  scrolling area shows the **Devcontainers** section and then the **Docker
  containers** section, each with a title. The apps inside an open container
  group use a smaller font, smaller icons and less vertical space than the group
  header.
- The scrolling area must start with a **Running artifacts** section when a web
  app has a runner. The section is absent when no runner exists. It lists one
  entry for each web app with a runner, by name. A runner is a running version
  or a running branch. A web app with one runner is one row that shows the
  version tag or the branch name. A web app with more runners is a group that
  opens to one row for each runner: versions from the newest tag down, then
  branches by name. Pages have no runner and are not listed.
- Selecting a runner row must open the runner on the **Stage**: the whole main
  area, at the bookmarkable route
  `/apps/devharbour/artifacts/run/<id>/<version|branch>/<commit or branch>`.
  Keep the frame of each opened runner loaded while its runner runs, to a cap of
  six frames per browser tab. When the route names a runner that does not run,
  show a recovery state with a link to Artifacts.
- Each runner row and the Stage header must provide **Open in Artifacts**, which
  opens the existing Artifacts view of that version or branch with Brimi and the
  Inspector, and **Open in new tab**. Ctrl/Cmd-click and middle-click on a runner
  row also open a new tab. The Stage header must also list the running versions
  and branches of the artifact, and provide Reload and a control that stops the
  version runner or pauses the branch runner.
- Explicit new-tab actions take precedence. A saved **Open directly in a new
  tab** preference also takes precedence over the default **Prefer DevHarbour**.
  Provide a visible **Open in new tab** action and support Ctrl/Cmd-click and
  middle-click. Preserve the validated standalone launch path and prevent the
  new tab from controlling the dashboard through its opener.
- The selected service must have a bookmarkable route. Back, Forward, and
  reload must select the route's service after server validation or show a
  recovery state. A poll must not attach an old entry to a different service
  just because it got the same host port.
- On switch, keep the previous compatible app mounted and sized but hidden
  and out of focus and accessibility navigation. The cap is six loaded apps per browser tab. At the cap, unload the least recently used
  inactive app, visibly distinguish it from a loaded app, and load it again
  on selection. Unloading or reloading a service is separate from closing a
  terminal or stopping a Brain command.

### Brain and terminals

- The Brain dock control must show the current grant count when Brain is
  enabled and open or close the right pane without changing the selected app.
  The pane must keep the existing grant scope, time left, activity, filters,
  Extend, Revoke, and shell handoff flows.
- When an app's container has a grant, the app bar must show its grant status
  and let the operator reveal that grant. Otherwise, use the existing reviewed
  grant flow. Opening a service, opening the pane, and selecting a grant must
  never create or extend a grant.
- When **Follow app** is on, an app switch selects its container's matching
  grant if one exists. Without a match, do not imply access to that container.
  When it is off, keep the operator's selection. On narrower desktop screens,
  the pane can overlay the service rather than squeezing it out of view.
- Switching apps and hiding the Brain pane
  must not stop commands, close a shell, or change who controls its input.
  **Open shell** must reveal the existing shell tab. Explicit stop and revoke
  keep the semantics in [Brain shell access](../feature_brain_access/feature_specification_brain_access.md).

### Failure and recovery

- Embed only validated services that meet the isolated-origin policy in the
  initial release. Do not embed a service on the dashboard's own origin in
  the persistent shell. Preserve upstream frame protections and existing
  access rules. A same-origin wrapper pins the inner frame to the validated
  service origin and does not permit top-level navigation. Do not treat the
  iframe load event as proof of compatibility. Browsers do not report every
  cross-origin framing failure to the dashboard, so the app bar always offers
  a new-tab action when it has a valid destination.
- If a service cannot be embedded, explain why when known and offer a
  validated new-tab destination when available. Keep the current app visible
  when the operator opens a service in a new tab. A stopped, removed or
  unapproved service must not render a stale frame. Offer retry or return to
  Home as appropriate; do not invent an unvalidated URL.

### Local HTTP

- Local app viewing is on by default with local access on `127.0.0.1`, without a proxy
  origin or the path gateway. An explicit `false` in the configuration turns it off. Bind the dashboard and app gateway to IPv4
  loopback on a Linux Docker host. Use one distinct `.localhost` hostname per
  approved container service. Do not enable the mode behind a reverse proxy or
  with Tailscale. Remote service frames continue to require isolated HTTPS.
- Serve each app from its own origin root. Require a live Docker container and
  an approved, unambiguous IPv4-loopback publication. With **Allow services on
  all interfaces** (on by default with local app viewing), accept an
  all-interface publication also, and connect to it on loopback. Do not claim
  that DevHarbour closes the original port. Recheck the binding for
  HTTP and WebSocket requests. Reject a changed binding rather than using the
  old app session for a different target.
- An authenticated frame exchanges a short-lived, single-use handoff for a
  host-only partitioned app cookie. Do not forward that cookie or the dashboard
  session to the service. The app session must stop authorizing requests when
  the dashboard session expires or is revoked. Browsers that do not support
  this cookie on localhost can use the separate launch path.

## Interfaces and constraints

- The [server viewer resolver](../../src/lib/server/serviceViewer.ts) validates
  route selection and launch targets against live Docker state and the current
  service policy. A route key identifies the service; it is not authorization.
  The shell uses `/apps/<service-ref>/<port>`. The server computes the reference
  from the service override key and, where present, the Compose replica number.
  It rejects ambiguous references rather than choosing a matching container.
  Do not put workspace paths, gateway secrets, or origin credentials in shell URLs.
- Initial page data and subsequent container polling must agree on service
  identity. On recreation, re-resolve the same identity and use the new target
  only after validation. Never restore a stale iframe URL from browser storage.
- One authenticated desktop shell must own the service selection, frame cache,
  Brain pane and terminal UI state. Preserve standalone `/service`, existing
  direct launches, the Brain MCP listener and grant authority, and terminal
  WebSocket authentication. Do not retain frames on logout or session expiry.

## Out of scope

Mobile layout changes, cross-origin app rewrites, changes to Docker publishing,
Brain authorization, a new terminal protocol, and cross-device dock sync.

## Verification

The [desktop shell browser checks](../../src/lib/testing/app-dock.e2e.ts) use disposable app fixtures and the compiled custom server.

- In the built custom server, open a permitted service from Home, switch to
  another app, then return. Verify the first app's local state and live
  connection survive until it is explicitly unloaded or evicted. Check Home,
  Back, Forward, bookmarked routes, and reload.
- Use disposable services: a permitted isolated service, a frame-denied
  service, and a service that stops or is recreated with a different binding.
  Verify safe fallback, no stale frame, and no cross-instance identity mix-up.
  Check an explicit new-tab click, the saved direct-launch preference, a
  blocked port, and a disabled gateway.
- Open a real terminal shell and a Brain shell in the production build. Switch
  apps with the Brain pane open, toggle **Follow app**, hide the pane and
  reveal the shell from activity. Verify the same connection, controller and
  grant. Verify logout removes the frame and that the mobile and standalone
  viewer flows still work.

## Request failures and Problems

The shell must distinguish an ongoing condition from the result of an action.
A request failure shown in context must offer the applicable recovery action
and let the operator dismiss the presentation. It must disappear when the
request recovers. An expired session must link to sign-in instead of offering
Retry. A failed write with an uncertain outcome must not be retried implicitly.

The desktop toolbar must provide a Problems list for request failures recorded
by its views. Selecting the bell must show the list below the toolbar, above
the active app. Opening the list clears the unread badge but keeps the entries.
Dismissing a notice must not clear its history. The list must keep
at most 50 entries in memory and provide an explicit Clear action. It must not
persist to disk or record terminal output or request headers.
Local workspace action failures must appear as dismissible toasts, without
automatically retrying writes. The service editor must show an invalid Start
path at its field and clear the validation message when the operator edits it.

## DevHarbour Terminal

The dock must provide a built-in Terminal at `/apps/devharbour/terminal`. It
opens in the main area and is independent of the state of other containers.
The header must identify that the shell runs in the DevHarbour container and
has Docker host access. The work directory for a new shell is the configured
workspace root. Opening an existing local workspace shell must select its tab
in this app without changing its working directory. Navigating away must not
stop the shell. A Brain terminal selected from the Brain pane must still open
and keep its existing input-handoff controls; the terminal tabs are hosted in
the main area, not in a bottom drawer.

## Activity

The built-in Activity app must list current and retained bootstrap, devcontainer
build, and Compose runs, newest first. The app must show state and time, and link
to retained logs where available. Live and completed actions remain available in
their source views. Leaving Activity must not cancel a run.

## Agent

The Agent app is a session app. It shows every Agent session in a history rail
and the selected session as Chat or as the OpenCode TUI. Opening the app must
not grant MCP access or expose the OpenCode credential. Switching views,
switching sessions or navigating away must not stop a session.

### Sessions and history

The history rail lists every Agent session of this DevHarbour, newest first.
Sessions that wait for a permission answer come first, under Needs your answer.
The other sessions group by the day of their last change: Today, Yesterday,
Previous 7 days, then by month. A dot marks a running session. Search filters by
title and container. The row menu renames a session, opens it in the TUI, or
archives it. Archive offers Undo for 8 seconds. The rail polls the history every
5 seconds while the app is visible.

An Agent session is an OpenCode session that the dashboard created with the
metadata `devharbour.agent = true`, in a scratch folder. Sessions of other
clients are not listed and cannot be opened through the Agent API.

### Session storage

DevHarbour stores each session's private files and artifacts under
`/dashboard-ai/agent` (mode 700). The OpenCode database stores conversation
history. Both use the existing named AI volume mounted at `/dashboard-ai`.
Restart, rebuild and update must reuse the same volume for an installed
instance. The dashboard resolves the private folder before opening the TUI;
the folder is not a user-facing workspace.

### Works in

A new session opens on "Start a conversation". The operator can send a message
without choosing a container, or select one or more eligible running
containers. A container without a DevHarbour grant offers Grant, which
opens the same grant review as Brain. Brain and the Agent share one grant per
container. Works in is stored in the session metadata and can change at any
time. Each Brimi prompt carries the current context as text, not as a file.
The dashboard transcript shows only the operator's message. Artifact editor
prompts use the same text delivery for instructions scoped to the current turn.
Works in tells the agent where to work; the grant is
the boundary. With no container, the session is a plain conversation.

### Permissions

Agent sessions deny tools by default. They allow `question` and restrict local
file reads and edits to the session's `artifacts/` directory. They deny the local
shell and subagents. The Session panel configures each source:

| Source           | Default | Ask behavior                                                                                                          |
| ---------------- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| DevHarbour MCP   | Ask     | Ask before executing a command, opening a shell or writing to stdin. Read-only calls do not prompt.                   |
| OpenWork Gateway | Ask     | Ask before each Gateway call.                                                                                         |
| Web              | Allow   | Ask before `websearch` or `webfetch` if switched to Ask. Web search also needs an available OpenCode search provider. |

Off disables the source. Allow skips the session prompt but does not override
server policies or container grants. For a pending request, the operator can
allow once or deny. For DevHarbour requests, the operator can also allow that
action for this session. The TUI uses the same session rules.

### Chat

Text and reasoning stream as events arrive. Reasoning folds to one line.
Markdown is sanitized. Code blocks show their language and have a Copy button.
A completed HTML code block offers Preview and Code views. The preview renders
in a sandboxed frame with an opaque origin and a restrictive content policy.

DevHarbour commands show in a card grouped by container. Output reads for the
same execution fold into the command row. The row distinguishes the tool call
from the command that it started, and shows the latest three output lines and a
progress count if the output contains a build counter. An open shell shows as
idle when it is ready. Reconnecting reloads the latest 100 messages. The
operator can interrupt a session.

The composer has Build and Plan, the model picker, the Tools button and Send.
The Tools button and the usage button in the header open the Session panel.
Assistant steps for one turn share a footer with duration, model and reported
usage. The Session panel shows cost, tokens by type, context use, time and
turns. Time and turn count reflect the messages loaded in the chat.

### Artifacts

The agent can save a self-contained HTML prototype to
`artifacts/<name>/index.html` in its session folder. The chat and Session panel
can open the prototype beside the conversation. The viewer offers Preview,
Code, reload and width controls. A save replaces the file. The transcript can
count saves but does not retain earlier versions. The bridge serves only the
HTML text from the selected session. The viewer uses a sandboxed frame.

### TUI

The TUI view opens the selected session with `opencode --session` in its scratch
folder, in wterm, because xterm.js renders the OpenCode TUI incorrectly. Each
session keeps its TUI while the app runs. It reuses the authenticated AI launch
API and persistent terminal.

### Bridge

The dashboard proxies only the operations needed for the history, models,
snapshots, prompts, interrupts, renames, archives, Works in, agents, models and
permission replies, session tools, artifact listing and reads, and a session-filtered event stream. The OpenCode server
address and password remain on the dashboard server. Mutations use the
dashboard authentication and same-origin policy. Model provider headers and
bodies are not sent to the browser. OpenCode 2.4.4 or later in the v2 series is
required.

### OpenWork in OpenCode

The DevHarbour OpenCode server must load the `opencode-openwork` plugin by default. DevHarbour adds
it to the inline OpenCode configuration once, next to any inherited plugins. `AI_OPENWORK_PLUGIN=0`
turns this off. OpenCode installs the package into its cache on first start, so that start needs
network access.

When the plugin is loaded and nobody has signed in, the Agent must show a sign-in panel above the
composer. The model picker must also offer the sign-in. Sign-in uses the plugin's device-code
method through the OpenCode server:

1. The operator selects **Sign in to OpenWork**.
2. DevHarbour shows the confirmation code and a link to the OpenWork sign-in page.
3. The operator signs in, chooses the organization and approves the code on any device.
4. DevHarbour polls the attempt. On completion it reloads OpenCode and loads the models again.

OpenCode keeps the credential in the DevHarbour AI volume. The browser never receives it.

The server defaults to the OpenWork Auto Router using the same model reference
and provider policy as the dev-bootstrap OpenCode feature. The chat picker
prefers that reference when it is available. Chat and TUI share the server.
The server sets `OPENCODE_DISABLE_FREE_MODELS=1` by default.
`AI_OPENWORK_ONLY=0` disables the OpenWork-only policy; set
`OPENCODE_DISABLE_FREE_MODELS=0` separately to opt back into free models.

### opencode in DevHarbour terminals

The `opencode` command in DevHarbour terminals must attach to the DevHarbour OpenCode server with
`--server` only for commands that accept it. Commands that only change local files or the binary
(`plugin add`, `plugin remove`, `mcp add`, `debug paths`, `upgrade`, `uninstall`, `acp`, `pair`,
`serve`, `service`) must run unchanged against the same home. After `plugin add`, `plugin remove`
or `mcp add` succeeds, the command must reload the server so the change applies.

### Workspace AI launch actions

Local Workspaces opens OpenCode TUI from each row's **Open with** menu. There is no separate AI folder browser. Old folder browser links return
to Home without launching a tool.

### OpenCode and DevHarbour MCP

When the built-in OpenCode runtime is enabled, DevHarbour must provide its MCP
server in the OpenCode configuration by default. The connection uses a separate
loopback-only listener and an ephemeral credential. It must not publish a new
external endpoint or expose the external Brain token. The listener shares the
same operator-created container grants and execution lifecycle as Brain. No
container access is granted automatically. The existing external Brain MCP
endpoint remains opt-in and its configuration is unchanged.

OpenCode runs with the DevHarbour operator's local filesystem and Docker access.
The Agent session rules close OpenCode's own tools in Agent sessions, but they
do not confine other OpenCode sessions, such as a TUI that the operator opens
in a workspace folder from a terminal. The MCP credential must not be sent to
the browser, placed in a repository, or printed in logs.

The volume also stores OpenCode configuration, credentials, data, state, cache
and the installed executable. Startup links the OpenCode home and config to the
mounted volume, following the dev-bootstrap OpenCode feature pattern. The
registry default is `devharbour_ai` (`dashboard_ai` where that volume exists); a named managed instance can use a
separate volume. Isolated test builds allocate a separate AI volume unless
one is selected explicitly.

The image seeds OpenCode 2.4.4 on a new AI volume. The existing persisted
executable is not overwritten: for an older existing installation, update it
explicitly and restart DevHarbour. Existing conversations and configuration
remain in the AI volume.

### Maximized app area

**Proposed** in the pull request stacked on [#97](https://github.com/axelthas/devharbour/pull/97).

- The header has a **Maximize the app area** button. It applies to every route in the main
  area: Home, service frames, artifacts, Agent, Editor, Terminal, Activity and Settings.
- Maximized mode hides the dock, the header and the Brain pane. The main area fills the window.
- The mode changes classes only. Frames, terminals, editors and Agent sessions stay mounted, so
  apps do not reload and running work continues.
- A **Restore** control stays at the top center of the app area. Escape also restores the layout
  when focus is in the DevHarbour shell. Keys typed inside an app frame stay with that app.
- The mode is not persisted. A reload shows the normal layout.
- Browser full screen (for example F11) is separate. Use both for a full-screen app.

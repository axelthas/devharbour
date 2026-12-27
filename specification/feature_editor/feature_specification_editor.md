# Editor

Builds on [Desktop app shell and Brain pane](../feature_app_shell/feature_specification_app_shell.md)
and [Service identity and launch](../feature_service_identity/feature_specification_service_identity.md).

## Purpose and scope

Operators can edit a project in a browser editor inside DevHarbour. The editor is
[code-server](https://github.com/coder/code-server). DevHarbour starts one code-server
process in a container when the operator opens its Editor, and the process stops when it
is idle. The [interactive mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-130772?version=2)
illustrates the layout; its data is simulated.

## Behavior

### Targets

- **Devcontainer or Docker container.** The Editor control of a running container row,
  the Editor entry of its dock group, and **Open with > Editor** open
  `/containers/<id>/editor`. code-server runs in that container. In a devcontainer it
  runs as the remote user and opens the workspace folder. In another container it runs
  as the container's default user and opens the image working directory.
- **Web app branch.** **Open with > Editor** in the header of a running web app branch opens
  `/containers/<runner>/editor` for its draft runner. code-server runs as `node` and opens
  `/app`. The server accepts a web app container only as a verified, editable branch runner;
  see [Open a branch in an editor](../feature_artifacts/feature_specification_artifacts.md#open-a-branch-in-an-editor).
  The runner has a read-only root file system, so it uses the read-only runtime volume.
- **Workspace.** The built-in Editor entry at the top of the dock and **Open with > Editor** on a
  local repository or workspace folder open `/apps/devharbour/editor`. code-server runs
  in a companion container from the DevHarbour image. The companion has the workspace
  root, no Docker socket, no DevHarbour credentials and no published port. The editor
  runs as the operator's numeric user. The companion does not run the DevHarbour
  entrypoint, so DevHarbour gives that user an account with the operator's name, a home
  directory and the zsh configuration of the image. Git refuses a user ID without an
  account. For a repository with a devcontainer this editor has the files but not the
  tools of the devcontainer.

### Runtime

- DevHarbour must use one pinned code-server release and must verify the SHA-256 of the
  downloaded archive before use.
- Devcontainers that DevHarbour builds get the named volume `devharbour-editor`,
  read-only, at `/opt/devharbour/editor`. DevHarbour fills the volume on the first start
  through a helper container that it creates and never starts.
- A container without that mount gets a copy of the runtime in `/opt/devharbour/editor`.
  The copy needs no restart. A recreation of the container removes it.
- A configuration that already mounts the editor target keeps its own mount.
- An image without glibc (Alpine) must be refused with a reason.

### Lifecycle

- Opening the route starts the editor and shows the real start steps. A failed start
  shows its reason and waits for **Try again**.
- One container has at most one editor. A second open selects the running editor.
- **Unload** removes the frame. **Stop editor** ends code-server in the container.
- code-server stops itself after `EDITOR_IDLE_MINUTES` (default 30) without a connection.
- The process survives a DevHarbour restart. A later start must find and reuse it.
- **Where editors run** lists each session with its container, user, runtime source and state.
- For a devcontainer, DevHarbour installs the extensions of
  `customizations.vscode.extensions` from Open VSX after the start. An extension that
  Open VSX does not offer is reported as unavailable; the start does not fail.

## Interfaces and constraints

- code-server listens on a Unix socket in a directory that only its user can enter. It
  uses no TCP port. DevHarbour reaches the socket through `docker exec` only.
- The editor needs an isolated origin for each session. With Tailscale, a session gets
  its own HTTPS origin from the
  [Tailscale service runtime](../../src/lib/server/tailscaleServiceRuntime.ts). With
  local app viewing, a session gets its own HTTP `.localhost` origin from the
  [local service dock](../../src/lib/server/localServiceDock.ts). Each gateway
  authenticates the dashboard session. Without `TAILSCALE_SOCKET` and without
  `LOCAL_SERVICE_DOCK=1` the Editor must report that it is unavailable.
- VS Code webviews load their content through a service worker. Each gateway must let
  the browser register the webview service worker of code-server for an editor session,
  and no other service worker. `Service-Worker-Allowed` stays removed. Chromium sends no
  partitioned cookie with a worker script request, so the local service dock serves
  this one public file to a host that has a live app session.
- The wrapper frame of an editor allows modal dialogs and new tabs. Other apps keep the
  stricter sandbox.
- The loopback bridge of a session accepts a connection only when its first request
  carries the session key. Only the gateway adds the key. Views, URLs and logs must not
  contain the key, the bridge port or the socket path.
- The browser supplies a container ID or the workspace flag, and a folder. The server
  resolves user, folder and extensions from live Docker state. A workspace folder must
  be inside `WORKSPACE_ROOT`.
- `GET, POST /api/editor`, `DELETE /api/editor/<id>` and `GET /api/editor/<id>/frame`
  are the API. Sessions live in process memory.
- Source: [sessions](../../src/lib/server/editor/sessions.ts),
  [runtime](../../src/lib/server/editor/runtime.ts),
  [workspace companion](../../src/lib/server/editor/workspace.ts).

## Out of scope

- The Editor without an isolated origin (no Tailscale and no local app viewing), and the
  phone layout.
- Microsoft C/C++ (`ms-vscode.cpptools`) and its `cppdbg` debugger. Its license does not
  permit use in code-server.
  The [vscode.dev tunnel](../feature_vscode_dev/feature_specification_vscode_dev.md)
  gives both.

## Verification

- [Editor smoke test](../../scripts/tests/editor-smoke.mjs): real Docker, disposable
  containers. It covers the copied runtime, the runtime volume, the bridge key, a
  WebSocket upgrade, reuse of a live editor, Open VSX installation, the Alpine refusal
  and Stop.
- Unit tests next to the editor modules, the gateway header test in
  `scripts/tests/tailscale-runtime.test.mjs`, and the override test in
  `scripts/tests/devcontainer-agent.test.mjs`.
- Manual, in a Tailscale deployment: open the Editor of a devcontainer, a Docker
  container and the workspace. Check the terminal user, Unload, Stop editor, sign-out,
  and a webview such as the Markdown preview.

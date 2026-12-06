# vscode.dev tunnel

Builds on [Editor](../feature_editor/feature_specification_editor.md).

**Proposed.** Tracked in [issue #88](https://github.com/axelthas/devharbour/issues/88).
Nothing in this specification is implemented.

## Purpose and scope

Operators can open a running devcontainer or Docker container in
[vscode.dev](https://vscode.dev), in a new browser tab. The result works like a local
VS Code window that is attached to the container: Microsoft VS Code Server runs in the
container, extensions come from the Visual Studio Marketplace, and the Microsoft C/C++
extension with its debugger is available. The [Editor](../feature_editor/feature_specification_editor.md)
cannot offer that extension.

DevHarbour starts a [VS Code tunnel](https://code.visualstudio.com/docs/remote/tunnels)
in the container on demand. A tunnel sends the editor traffic through Microsoft dev
tunnels and needs a GitHub account. For that reason the feature is off by default.

## Behavior

### Enablement

- The feature is available only when the deployment sets `VSCODE_DEV_ENABLED=1`.
  Without it, DevHarbour must show no vscode.dev control and must refuse the API.
- Before the first tunnel, DevHarbour must show these facts and must wait for the
  operator to accept them:
  - The tunnel uses the Microsoft dev tunnels service. Editor traffic leaves the tailnet.
  - The Visual Studio Code Server license terms apply.
  - The tunnel is registered to the GitHub account that signs in.
- DevHarbour records the acceptance with its time and the CLI version. A new CLI version
  does not need a new acceptance.

### Start

- **vscode.dev** on a running container row, in **Open with**, and in the Editor header
  of a container opens `/containers/<id>/vscode-dev`. The page shows the real steps:
  check the container, provide the CLI, sign in, start the tunnel.
- DevHarbour must use one pinned VS Code CLI release and must verify the SHA-256 of the
  downloaded archive before use. It uses the static Linux build, so an Alpine image is
  supported.
- The CLI goes into the editor runtime of the container, `/opt/devharbour/editor`: the
  read-only volume when the container has it, a copy when it does not.
- The tunnel runs as the same user as the Editor: the remote user in a devcontainer, the
  default user in another container. Its working directory is the workspace folder.
- The tunnel name is `dh-`, at most 12 characters of the container name, a hyphen, and
  4 characters of the container ID. VS Code allows 20 characters.
- One container has at most one tunnel. A second open selects the running tunnel.
- A failed step shows its reason and waits for **Try again**. A container without
  outbound HTTPS access must fail with that reason.

### Sign-in

- When the CLI in the container has no valid sign-in, DevHarbour starts the GitHub device
  flow of the CLI. The page shows the device code, a copy control and the link to
  `https://github.com/login/device`.
- The sign-in step ends when the CLI reports success, when the operator cancels, or
  after 15 minutes.
- The sign-in belongs to one container and its user. It stays in the CLI data directory
  in the home directory of that user. A recreation of the container removes it unless
  the home directory is a volume.

### Use

- When the CLI reports that the tunnel is connected, the page shows **Open vscode.dev**.
  The control opens `https://vscode.dev/tunnel/<name>/<folder>` in a new tab.
- DevHarbour must never load vscode.dev in a frame.
- vscode.dev asks the operator to sign in with the same GitHub account once per browser.
  DevHarbour takes no part in that sign-in.
- **Where editors run** lists each tunnel with its container, user, tunnel name and state.

### Stop and remove

- **Stop tunnel** ends the tunnel process and the VS Code Server in the container. The
  sign-in and the tunnel registration stay, so the next start needs no sign-in.
- **Remove** stops the tunnel, unregisters it from the account and signs the CLI out.
- A tunnel stops when its container stops. DevHarbour does not start it again.
- The tunnel survives a DevHarbour restart. A later open must find and reuse it.

## Interfaces and constraints

- Every command is a fixed argument vector that the server builds and runs through
  `docker exec`. The browser supplies a container ID only. The server resolves user and
  folder from live Docker state, as for the Editor.
- The CLI uses its own data directory, `.devharbour/vscode-cli` in the home directory of
  the user. It must not read or change the default `.vscode/cli` directory.
- DevHarbour passes `--accept-server-license-terms` only after the operator accepted the
  terms in DevHarbour.
- DevHarbour must not store, log or return the GitHub token of the CLI. The device code
  appears only in the view of the sign-in step, and DevHarbour drops it when that step ends.
- The tunnel needs no Tailscale service origin and no published port. The CLI makes
  outbound connections only.
- A GitHub account can register 10 tunnels. The page must name this limit when a start
  fails for it, and **Remove** releases one registration.
- `GET, POST /api/vscode-dev` and `DELETE /api/vscode-dev/<id>` are the API. Sessions
  live in process memory. The acceptance record lives in the DevHarbour data volume.

## Out of scope

- vscode.dev for the workspace of DevHarbour. Local repositories use the Editor.
- A tunnel that starts with the container, and `code tunnel service`.
- Sign-in with a Microsoft account.
- One sign-in for all containers. DevHarbour would have to copy a GitHub token into
  each container.
- Installation of the extensions of `customizations.vscode.extensions`. vscode.dev
  offers them through its own recommendations.
- The phone layout.

## Verification

- Unit tests for the tunnel name, the parser of the device code and the parser of the
  tunnel status.
- A smoke test against real Docker with disposable containers: the copied CLI on a
  glibc image and on an Alpine image, the refusal without acceptance, the device code of
  a sign-in that the test then cancels, and Stop with no remaining process.
- Manual, with a GitHub account: accept the terms, sign in, open vscode.dev, check the
  terminal user and the workspace folder, install the Microsoft C/C++ extension, start a
  `cppdbg` session, then use Stop tunnel and Remove. Check that the tunnel is gone from
  the Remote Explorer of the account.

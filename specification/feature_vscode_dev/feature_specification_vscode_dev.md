# vscode.dev tunnel

Builds on [Editor](../feature_editor/feature_specification_editor.md). Tracked in
[issue #88](https://github.com/axelthas/devharbour/issues/88).

## Purpose and scope

Operators can open a running devcontainer or Docker container in
[vscode.dev](https://vscode.dev), in a new browser tab. Microsoft VS Code Server runs in
the container, and extensions come from the Visual Studio Marketplace. This gives the
Microsoft C/C++ extension and its debugger, which the
[Editor](../feature_editor/feature_specification_editor.md) cannot offer.

DevHarbour starts a [VS Code tunnel](https://code.visualstudio.com/docs/remote/tunnels)
in the container on the operator's command. A tunnel sends the editor traffic through
Microsoft dev tunnels and needs a GitHub account. For that reason the feature is off by
default.

## Behavior

### Enablement

- The feature is available only when the operator enables the `vscode-dev` setting
  (**vscode.dev** in Settings). The launcher then sets `VSCODE_DEV_ENABLED=1`.
  Without it, DevHarbour must show no vscode.dev control and must refuse the API.
- Before the first tunnel, the page must show these facts and must wait for the operator
  to accept them:
  - The tunnel uses the Microsoft dev tunnels service. Editor traffic leaves the tailnet.
  - The Visual Studio Code Server License Terms and the Microsoft Privacy Statement apply.
  - The tunnel is registered to the GitHub account that signs in. An account can register
    10 tunnels. At that limit, the VS Code CLI deletes an unused tunnel of the account.
- DevHarbour records the acceptance with its time and the CLI version in its data volume.

### Web app branches

- **Open with > vscode.dev** on a running web app branch opens the page of its draft runner.
  The server applies the branch checks of the
  [Editor](../feature_editor/feature_specification_editor.md). The CLI keeps its sign-in below
  `HOME=/tmp` of the runner, so the sign-in ends when the branch pauses. A Brain grant to the
  same branch runs as the same user and can read that sign-in.

### Start

- **vscode.dev** on a running container row, in **Open with**, and in the header of a
  container Editor opens `/containers/<id>/vscode-dev`. Opening the page starts nothing.
  **Start tunnel** starts the tunnel, and the page shows the real steps.
- DevHarbour must use one pinned VS Code CLI release and must verify the SHA-256 of the
  downloaded archive before use. The CLI is the static Linux build, so it runs on glibc
  and Alpine images.
- The CLI goes into the editor runtime of the container, `/opt/devharbour/editor`: the
  read-only volume when the container has it, a copy when it does not. The program
  belongs to root.
- The tunnel runs as the same user as the Editor: the remote user in a devcontainer, the
  default user in another container. Its working directory is the workspace folder.
- The tunnel name is `dh-`, at most 12 characters of the project name, a hyphen, and
  4 characters of the container ID. VS Code allows 20 characters.
- One container has at most one tunnel. A second start selects the running tunnel.
- A failed start shows its reason, with the last error line of the CLI, and waits for
  **Try again**. The container needs outbound HTTPS access and CA certificates. A user
  without a writable home directory is refused.

### Sign-in

- When the CLI has no valid GitHub sign-in, it writes a device code. The page shows the
  code, a copy control and the link to `https://github.com/login/device`.
- The start fails when the operator does not confirm the code within 15 minutes.
  **Cancel** stops the tunnel process.
- The sign-in belongs to one container and its user. It stays in the CLI data directory
  in the home directory of that user. A recreation of the container removes it unless
  the home directory is a volume.

### Use

- When the CLI reports a connection to the tunnel service, the page shows **Open
  vscode.dev**. The control opens `https://vscode.dev/tunnel/<name>/<folder>` in a new tab.
- DevHarbour must never load vscode.dev in a frame.
- vscode.dev asks the operator to sign in with the same GitHub account once per browser.
  DevHarbour takes no part in that sign-in.
- **Where editors run** lists each tunnel with its container, user, tunnel name and
  state. The dock group of a container with a tunnel has a vscode.dev entry.

### Stop and remove

- **Stop tunnel** ends the tunnel process and the VS Code Server in the container. The
  sign-in and the tunnel registration stay, so the next start needs no sign-in.
- **Remove** stops the tunnel, unregisters it from the account and signs the CLI out.
  When the CLI cannot unregister the tunnel, DevHarbour reports that and keeps the sign-in.
- A tunnel has no idle stop. It ends when its container stops, and it leaves the list.
- The tunnel survives a DevHarbour restart. A later start must find and reuse it.

## Interfaces and constraints

- Every command is a fixed argument vector that the server builds and runs through
  `docker exec`. The browser supplies a container ID only. The server resolves user and
  folder from live Docker state, as for the Editor.
- The CLI uses its own data directory, `.devharbour/vscode-cli` in the home directory of
  the user. Only that user can enter it. DevHarbour must not read or change the default
  `.vscode/cli` directory. VS Code Server uses its default directory, `.vscode-server`.
- DevHarbour passes `--accept-server-license-terms` only after the operator accepted the
  terms in DevHarbour.
- DevHarbour must not read, store, log or return the GitHub token of the CLI. The device
  code is valid for one sign-in. It appears in the sign-in view and in the CLI log in the
  data directory.
- The tunnel needs no Tailscale service origin and no published port. The CLI makes
  outbound connections only.
- `GET, POST /api/vscode-dev` and `DELETE /api/vscode-dev/<id>` (with `?remove=1` for
  Remove) are the API. Sessions live in process memory.
- Source: [tunnels](../../src/lib/server/vscodeDev/tunnels.ts),
  [CLI](../../src/lib/server/vscodeDev/cli.ts),
  [terms](../../src/lib/server/vscodeDev/terms.ts),
  [CLI output parsers](../../src/lib/vscodeDevTypes.ts).

## Out of scope

- vscode.dev for the workspace of DevHarbour. Local repositories use the Editor.
- A tunnel that starts with the container, and `code tunnel service`.
- Sign-in with a Microsoft account.
- One sign-in for all containers. DevHarbour would have to copy a GitHub token into
  each container.
- Installation of the extensions of `customizations.vscode.extensions`.
- The phone layout.

## Verification

- [Unit tests](../../src/lib/vscodeDevTypes.spec.ts) for the tunnel name, the vscode.dev
  address, the device code, the CLI status and the CLI error line.
- [Tunnel smoke test](../../scripts/tests/vscode-dev-smoke.mjs): real Docker, disposable
  containers, no GitHub account. It covers the copied CLI on a glibc image and on an
  Alpine image, the runtime volume, the device code, reuse of a live tunnel process, a
  user without a home directory, an image without CA certificates, Stop and Remove
  without a sign-in.
- Manual, with a GitHub account: accept the terms, sign in, open vscode.dev, check the
  terminal user and the workspace folder, install the Microsoft C/C++ extension, start a
  `cppdbg` session, then use Stop tunnel and Remove. Check that no VS Code Server process
  remains and that the tunnel is gone from the Remote Explorer of the account.

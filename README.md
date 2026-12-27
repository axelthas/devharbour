# DevHarbour

![DevHarbour logo](static/devharbour-logo.svg)

DevHarbour is a self-hosted dashboard for development environments. Build and run
Dev Containers and Docker Compose sandboxes, then open terminals, editors, AI
coding tools, and project services from your browser.

![DevHarbour dashboard with running devcontainers, local workspaces and a Compose sandbox](docs/screenshots/desktop-dashboard.png)

Phones get a dedicated mobile interface for containers, services, terminals and
agent activity.

<p align="center">
  <img src="docs/screenshots/mobile-containers.png" alt="DevHarbour containers on a phone" width="260">
  <img src="docs/screenshots/mobile-services.png" alt="DevHarbour Compose services on a phone" width="260">
  <img src="docs/screenshots/mobile-agent.png" alt="DevHarbour agent activity on a phone" width="260">
</p>

## Quickstart

**You need:** A Linux host with running Docker that your user can access, Bash,
`curl`, and Python 3.9+. You do not need Node.js.

1. On the Docker host, run the [installer](scripts/install-devharbour.sh) as your
   normal user, without `sudo`. The command runs the installer from `main`.
   Only run the installer from a source you trust.

   ```bash
   curl -fsSL https://raw.githubusercontent.com/axelthas/devharbour/main/scripts/install-devharbour.sh | bash
   ```

2. Start DevHarbour. The command asks no question.

   ```bash
   devharbour
   ```

   If the command is not on your `PATH`, use `~/.local/bin/devharbour` or follow
   the installer's `PATH` instructions.

3. Open the setup link that the command prints, and set your login password. The
   page also shows what the first start decided for you.
   The link works once and for 24 hours. `devharbour reset-password` prints a new link.

The first start uses `ghcr.io/axelthas/devharbour:latest`, listens on this
computer only, and uses port 3000. When port 3000 is in use, it uses the next free
port and prints it. When exactly one SSH agent runs on the host, DevHarbour connects
it. Otherwise DevHarbour starts without an agent, and Git over SSH does not work
until you select an agent in **Settings**, **Workspace and SSH**.

You configure everything else in DevHarbour: select the gear in the header.

## Open your first project

Select **New workspace** in the title row of **Local Workspaces**. The menu has two
items:

- **Empty workspace.** Enter a folder name and select **Create**. Paste the Git URL of
  a repository and select **Clone**. A repository with a `devcontainer.json` then
  shows **Build & Start**.
- **Complete solution.** A guided setup with Dev Bootstrap. When Dev Bootstrap is not
  installed, the item is **Install Dev Bootstrap**.

The workspace root of a new installation is `~/devharbour-workspaces`. Workspaces
have the order `<workspace-root>/<project>/<repository>`. Use **Open with** to open a
terminal or editor. Use **Services** to open the ports that the container publishes.

## Switch between services on desktop

With private Tailscale HTTPS or **Local app viewing** configured, **Services → Open in DevHarbour** opens
an approved service in the main area and adds it to the left dock. Switch back
with **Home** or the dock. The six most recently used app frames stay loaded.
Brain and the terminal drawer remain available while you switch.

Use **Open in new tab**, Ctrl/Cmd-click, or middle-click to open an app separately.
An app that blocks framing or requires an external sign-in can still use this
path. Without an isolated service origin, DevHarbour keeps the existing separate
launch behavior. Phone controls are unchanged.

**Local app viewing** is on by default when DevHarbour listens on `127.0.0.1`
without a proxy origin, the path gateway or Tailscale. With Tailscale access,
**Allow services on all interfaces** is on by default. Local app viewing has its
own **Allow services on all interfaces** setting in **Access**, also on by
default: DevHarbour then opens a service that Docker publishes on `0.0.0.0`,
and connects to it on loopback. The original port of that service stays
reachable on the network of the host. Turn any of these settings off in
Settings; an explicit off stays off. For local app viewing, open the
printed loopback address from a browser on the Docker host. The app must publish
its port on IPv4 loopback or, with the setting above, on all interfaces. The dashboard stays on HTTP and serves each app on a
separate `.localhost` hostname. The browser must support partitioned cookies on
HTTP localhost subdomains (verified in Chromium). Do not use this mode with
Tailscale, a reverse proxy, or a non-loopback bind address.

## Open an installed web app on a phone

Connect the phone to the private Tailscale network. In **Artifacts**, **Open**
uses the selected installed release. **Copy app link** copies that same private
HTTPS address without opening another tab. In **Details**, **Open** on a version
pins its installed commit. **Open** or **Copy … link** on a branch uses only
that branch, including `working-copy`. Starting a pinned version does not
select it as the installed release. If a runner stops, the app link identifies
the requested runner and offers a start or retry action. It never starts a
runner on its own. Desktop web app previews still use their embedded viewer.
Static Pages keep their sandboxed viewer on both layouts.

Open the **release link** in Safari. Use **Share → Add to Home Screen** and turn
on **Open as Web App**. Install from the app document, not from DevHarbour, a
sign-in page, or a branch. An older shortcut created on DevHarbour's dashboard
origin should be replaced with this shortcut. The app supplies its own viewport,
safe-area styling, title, theme colour, manifest, and icons. For a root-hosted
app, set the manifest `id`, `start_url`, and `scope` to `/`. Link the manifest
with `crossorigin="use-credentials"` and serve the touch icon from the app itself.
DevHarbour does not substitute its own metadata if an older release lacks these
files. Safari and iOS control the toolbar and status area.

The release address follows the selected release and survives runner replacement.
It requires DevHarbour sign-in, stays on private Tailscale Serve, and separates
app, branch, and pinned-version origins by HTTPS port. The proxy never sends the
dashboard's session cookie to the app. The default durable port range is
`8500-8599` (`TAILSCALE_APP_PORTS`), separate from `TAILSCALE_SERVE_PORTS`. Allow
these ports in the tailnet access policy. Keep the Tailscale hostname, port range,
and `TAILSCALE_STATE_FILE` journal to retain existing links. Ports for previously
issued URLs stay reserved so an old shortcut cannot open a different app.
A host without a usable private range, including an HTTP-only Local app viewing
host, reports that stable HTTPS is unavailable instead of issuing a runner URL.

## Edit code in DevHarbour

Configure these options in **Settings**. Settings shows the content of the JSON
configuration file. Do not pass options on the command line.

- **Editor** opens code-server in a running container or in the workspace. It
  needs an isolated origin for each editor: configure Tailscale access, or keep
  **Local app viewing** on for a browser on the Docker host.
- **vscode.dev** is off by default. Enable **vscode.dev** in Settings and recreate
  DevHarbour. The control then appears on running containers and in **Open with**.
  Editor traffic passes Microsoft dev tunnels, and you sign in with GitHub.
- A running web app branch has **Open with** in its header. It opens the branch files in
  the Editor, in local VS Code, or in vscode.dev when it is enabled.

### AI and optional devcontainer services

DevHarbour starts OpenCode for Brimi and the OpenCode TUI. The launcher mounts
the persistent AI state volume at `/dashboard-ai`. Mount a dedicated named volume
at that path if you start the image directly. DevHarbour does not install or
start OpenChamber.

If you install OpenChamber separately in a devcontainer, use the following
configuration to allow DevHarbour to display it in a frame.

OpenChamber refuses a frame unless `OPENCHAMBER_FRAME_ANCESTORS` names the page
that frames it. DevHarbour sets `DDASH_OPENCHAMBER_FRAME_ANCESTORS` in its own
environment at start:

| Access             | Value                                             |
| ------------------ | ------------------------------------------------- |
| Tailscale or proxy | The configured origin                             |
| Local app viewing  | `http://localhost:<port> http://127.0.0.1:<port>` |
| Other              | Empty                                             |

Pass the value to OpenChamber in `devcontainer.json`:

```json
"containerEnv": {
	"OPENCHAMBER_FRAME_ANCESTORS": "${localEnv:DDASH_OPENCHAMBER_FRAME_ANCESTORS}"
}
```

Rebuild the devcontainer from DevHarbour after you change how you reach
DevHarbour. Do not put this variable in `devcontainer.env`: DevHarbour replaces
it. That file is for values that DevHarbour cannot derive, such as
`OPENCODE_PASSWORD`.

## Run more copies of a Compose sandbox

1. In **Local Workspaces**, open the **Sandbox** panel of a repository with a
   Compose file.
2. Select **New instance**. DevHarbour reserves a free slot and prepares the
   instance. Nothing starts.
3. In **Target**, select the instance. Select **Start**.
4. To remove the instance, select **Remove instance** and review the preview.
   Volumes stay.

Instances need Docker Compose 2.24.4 or later. Instance subnets come from
`10.231.{slot}.0/24` by default. Set `DEVHARBOUR_INSTANCE_POOL` to change the
template and `DEVHARBOUR_INSTANCE_RESERVED` to keep CIDR ranges free.

## Manage DevHarbour

Select the gear in the desktop header, or **Settings** in the mobile **Host** sheet.
Each setting states what it is for and has one pill:

- **Live:** the change applies at once. Nothing restarts.
- **Recreate:** DevHarbour replaces its container and keeps its volumes. Your
  devcontainers keep running. You sign in again.

**Save only** stores Recreate changes without applying them. **Save & recreate**
reviews and applies them. Direct launcher deployments do not have managed Settings.

The `devharbour` command controls DevHarbour and selects its version. It has no
setting options.

| Command                         | What it does                                              |
| ------------------------------- | --------------------------------------------------------- |
| `devharbour`                    | Start DevHarbour and print its address.                   |
| `devharbour stop`               | Stop DevHarbour. Devcontainers keep running.              |
| `devharbour restart`            | Restart DevHarbour and apply saved settings.              |
| `devharbour status`             | Show the state and whether saved settings are applied.    |
| `devharbour logs`               | Show the logs.                                            |
| `devharbour open`               | Open the last successfully applied address.               |
| `devharbour update`             | Update DevHarbour and this command to the newest version. |
| `devharbour use <version>`      | Run a published image version, for example `latest`.      |
| `devharbour use --branch <ref>` | Build and run a source branch, tag or commit.             |
| `devharbour reset-password`     | Print a new one-time link that sets the login password.   |

The banner of the command shows the selected version: the image tag, the
released version and the commit (`latest 2.0.0 (ecb0eb95bb62)`), or the ref and
the commit of a source build (`main (42d293653d6f)`).

Run `devharbour update` to update DevHarbour. It pulls the newest image, or builds
the newest commit of a selected source branch, and replaces the container after
your approval. Volumes and configuration stay.

The `devharbour` command updates itself from the selected image. Each image
carries the files of the command. On `start`, `use` and `update`, the command
installs the files of the selected image and continues as that revision, so the
command and the image always match. You do not run the installer again. A command
that was installed before this function needs the installer one more time. See the
[command reference](scripts/README.md#installed-devharbour-cli) for approvals,
private files, and upgrades from Devcontainer Dashboard.

## Optional: connect an external agent over MCP

Enable the DevHarbour MCP server in Settings. It is off by
default. In your agent's MCP client, enter the `/mcp` URL shown in the **Brain**
panel and set `Authorization: Bearer <token>`. If the agent runs off-host, it
needs a reachable HTTPS endpoint.

Select **Grant Brain** on each running container the agent may use. Agents can
ask for more time, but only the operator can extend or revoke access.

To let agents grant themselves access instead, turn on **Autogrant** in **Settings > AI and
MCP**. Agents can then open any running container except DevHarbour itself, and a DevHarbour
browser, without asking. A banner lists every automatic grant while Autogrant is on. Turning
it off ends all automatic grants. Manual grants work either way.

![An agent works in a granted devcontainer while the operator watches each command](docs/screenshots/desktop-agent.png)

DevHarbour has Docker access, and anyone who can sign in has operator access.
Keep the dashboard on localhost or a trusted private network. Optional Tailscale
Funnel exposes the token-protected MCP endpoint, not the dashboard. See the
[MCP access guide](specification/feature_brain_access/feature_specification_brain_access.md)
for connection details and grant behavior.

## Develop DevHarbour

For local development, use Node.js 22, Docker access, and a C++ build toolchain
with Python 3 for `node-pty`. Run `npm ci` from a checkout. Then set
`DASHBOARD_PASSWORD` and `WORKSPACE_ROOT` to a login password and an existing
workspace directory, respectively. Start Vite with `npm run dev -- --host 127.0.0.1`.
For production checks, see [AGENTS.md](AGENTS.md#build--test). After a build,
run `node scripts/capture-readme-screenshots.mjs` to refresh the README
screenshots from demo data.

## More documentation

- [Deployment and CLI reference](scripts/README.md): configuration, SSH agent
  forwarding, Tailscale, and the direct launcher.
- [Settings guide](specification/feature_settings/feature_specification_settings.md):
  saved versus applied configuration and recovery after a failed recreation.
- [Compose sandbox guide](specification/feature_compose_sandbox/feature_specification_compose_sandbox.md):
  run sandboxes and connect devcontainers to their networks.
- [Compose instances guide](specification/feature_compose_instances/feature_specification_compose_instances.md):
  instances, kinds, the `x-devharbour` descriptor and presenters.
- [Developer guide](AGENTS.md) and [architecture](ARCHITECTURE.md): local
  development, project conventions, and checks.

### Native OpenCode chat and existing AI volumes

The Agent app provides a native chat and an OpenCode TUI. Native chat requires
OpenCode v2.4.4 or later in the v2 series. New AI volumes are seeded with 2.4.4;
an existing AI volume keeps its own executable. To update an older persisted
installation, run `~/.opencode/bin/opencode upgrade 2.4.4` as the DevHarbour
operator inside its container, then restart DevHarbour. Do not remove the AI
volume: it holds conversations and configuration. OpenCode permission prompts
follow its configured policy; they are not a sandbox for its Docker or filesystem
access.

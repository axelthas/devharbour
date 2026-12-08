# Mockup: streamlined setup and settings

This page is a design proposal. It does not describe implemented behaviour. The [Settings specification](../feature_specification_settings.md) stays the authority until the implementation changes it.

The [interactive mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-133072?version=2) shows the whole flow in seven steps. Versions, host names, ports, commits and routes in the mockup are sample values.

## Goal

An operator installs and starts DevHarbour without answering a question. After that, the operator configures everything inside DevHarbour. Each setting states what it is for and what a change costs.

## Flow

| Step | Screen                    | Today                                                                                                                    | Proposal                                                                                                                                     |
| ---- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Install and start         | The first run asks for a password, needs exactly one verifiable SSH agent, and uses port 3000 or fails                   | Two commands and no questions. The command uses port 3000 when it is free, otherwise the next free port                                      |
| 2    | First visit               | The password is typed into the terminal                                                                                  | The command prints a one-time link. The link opens one screen that sets the login password                                                   |
| 3    | First workspace           | Home opens with empty lists. The operator creates the workspace folder and clones repositories in a terminal on the host | Home states that setup is done and names one next step. The operator starts an empty workspace and clones into it, or installs Dev Bootstrap |
| 4    | Settings in the main area | The gear opens `/settings` as a separate page. All fields say Recreate, as a pill or as text                             | The gear opens Settings in the main area. Each setting has one apply-policy pill and an explanation                                          |
| 5    | Tailscale, guided         | The operator sets the Tailscale operator and runs `tailscale serve` for port 443 by hand                                 | DevHarbour checks the host, gives the one command that needs sudo, serves itself on 443, and lists all routes                                |
| 6    | Image or local build      | The source ref is a free-text field                                                                                      | A menu of the branches and tags of the DevHarbour repository, with search and Fetch                                                          |
| 7    | The command               | About 45 flags repeat the configuration file                                                                             | The command controls DevHarbour and selects the version                                                                                      |

## First start

- The first start has these defaults: loopback only, port 3000 or the next free port, workspace `~/devharbour-workspaces`, published image `latest`, no SSH agent, no Tailscale, no MCP listener.
- The command saves the selected port in the configuration file. A later start uses the saved port and reports a conflict; it does not move the port silently.
- Docker access is the only prerequisite that stops the first start.
- A missing SSH agent does not stop the first start. Git over SSH is unavailable until the operator selects an agent in **Workspace and SSH**.
- No password exists after the first start. The command prints a link with a one-time code. DevHarbour accepts the code once, from loopback only, and then requires the password. `devharbour reset-password` prints a new link.

## First workspace

Home has no setup checklist. Optional settings stay in Settings.

- A one-line banner states that DevHarbour is set up and names one next step. The banner has a close control, and it goes away when the first devcontainer runs.
- When no workspace exists, **Local Workspaces** shows **Start your first workspace** with two choices:
  - **Empty workspace.** The operator enters a folder name. DevHarbour creates the folder below the workspace root. The operator then clones a repository into it with its Git URL and selects **Build & Start**. An HTTPS URL works at once. An SSH URL needs an SSH agent, and the form links to that setting.
  - **Complete solution with Dev Bootstrap.** The panel explains the tool and shows the checks of the existing installer next to the fix for each failed check. A fresh installation has no SSH agent, so the **SSH key in the agent** check fails and links to **Workspace and SSH**. After the install, the Bootstrap strip shows **New workspace**, which opens the existing guided setup.
- After the first workspace exists, the Bootstrap strip keeps a compact **Install** action.

Create workspace and Clone repository are new server actions. Today the server can list and remove workspaces, but it cannot create a folder or clone a repository.

## Settings in the main area

- The gear in the header opens Settings in the main area. The sidebar, the Brain pane and the terminal bar stay in place.
- The section list is: General, Access, Tailscale, Workspace and SSH, Devcontainers, AI and MCP, Version, Config file.
- Each setting shows its name, one apply-policy pill, a short explanation of its purpose, and its control.
- **Config file** shows the redacted JSON read-only. The file remains the single store of settings.

### Apply policies

Each setting has exactly one policy. The pill is the only marker; no setting uses plain text for it.

| Policy   | Effect                                                                               | Operator action                    |
| -------- | ------------------------------------------------------------------------------------ | ---------------------------------- |
| Live     | Applies at once. Nothing restarts. The row shows **Applied**                         | None                               |
| Restart  | Restarts the DevHarbour process. Containers and their terminals keep running         | **Restart to apply** in the bar    |
| Recreate | Replaces the DevHarbour container and keeps its volumes. The operator signs in again | **Review and recreate** in the bar |

Restart and Recreate changes collect in one bar at the bottom of the main area. The bar shows the number of changes and the heaviest policy among them.

The table below is the design target. Each classification must be confirmed against the implementation before it ships.

| Policy   | Settings                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live     | Host label, restart policy (`docker update`), editor idle time, startup wait, login password, VS Code SSH host, environment files, public MCP Funnel route |
| Restart  | MCP listener and its port, vscode.dev tunnels, Dev Bootstrap install at start, Tailscale service port range                                                |
| Recreate | Access mode, port, bind address, workspace folder, SSH agent, known hosts file, Tailscale on or off, image version, local build ref                        |

## Tailscale

1. The operator selects **Set up Tailscale access**. DevHarbour changes nothing at this point.
2. DevHarbour checks four items: Tailscale runs on the host, the host is signed in, the operator account may manage Serve without sudo, and HTTPS certificates are on for the tailnet.
3. When the permission check fails, DevHarbour shows one command, `sudo tailscale set --operator=<user>`, with **Copy** and **Check again**. This is the only manual Tailscale command.
4. DevHarbour lists what it will serve. The operator selects **Turn on Tailscale access**. This is one Recreate, because Tailscale mode uses host networking and the tailscaled socket.
5. DevHarbour serves its own port on HTTPS port 443 each time it starts, and removes the route when it stops.

The Tailscale section then shows every Serve and Funnel route of the host in one table: HTTPS port, target, reach (tailnet or internet), creator (DevHarbour or the operator), and lifetime. DevHarbour does not change routes that it did not create. Public MCP access (Funnel) is a Live toggle in this section, and its route appears in the table.

Note: Tailscale controls Serve permission through the operator setting of the host, not through a Unix group. The request text says group; the mockup uses the operator setting.

## Version

- **Run DevHarbour from** selects **Published image** or **Local build**.
- Published image: a menu of the registry tags.
- Local build: the existing Git ref menu with the branches and tags of the DevHarbour repository, search, and **Fetch**.
- DevHarbour builds the image before it replaces the container. A failed build changes nothing.

## The command

| Command                             | Purpose                                      |
| ----------------------------------- | -------------------------------------------- |
| `devharbour`                        | Start DevHarbour and print its address       |
| `devharbour stop`                   | Stop DevHarbour. Devcontainers keep running  |
| `devharbour restart`                | Restart DevHarbour and apply saved settings  |
| `devharbour status`, `logs`, `open` | Show state, follow the log, open the browser |
| `devharbour use <version>`          | Run a published image version                |
| `devharbour use --branch <ref>`     | Build and run a source branch, tag or commit |
| `devharbour reset-password`         | Print a new one-time setup link              |

Global options: `--config PATH` and `--version`.

Removed: every flag that sets a value of `settings`, `--instance-name`, `--restart-policy`, `--image-source`, `--source-ref`, `--rebuild`, `--clear`, `--env-file`, `--allow-exposure`, and the commands `setup`, `configure`, `apply` and `build`. The direct launcher `scripts/run-dashboard.sh` keeps its flags; it is the internal interface between the command and Docker.

## Open decisions

| Question                                                                                             | Proposal in the mockup                                           |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| How is the first password set without a terminal prompt?                                             | A one-time link, accepted once from loopback                     |
| Do `--non-interactive`, `--replace` and `--adopt` stay?                                              | Removed in the mockup. Scripts and legacy adoption may need them |
| Does `devharbour restart` apply saved Recreate settings?                                             | Yes. It replaces `devharbour apply`                              |
| Does DevHarbour set the Tailscale operator itself through Docker?                                    | No. The operator runs one command with sudo                      |
| Do existing installations keep their saved settings and instance names?                              | Yes. Only the flags are removed                                  |
| Is Dev Bootstrap the only setup tool on Home, or does Home list every configured bootstrap provider? | Dev Bootstrap only                                               |
| Is the gateway (non-Tailscale remote access) part of **Custom address**?                             | Yes, not designed in detail in this mockup                       |

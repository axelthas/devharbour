# Deployment scripts

## Structure

Executable scripts define small, named functions and call one `main` entrypoint at
the end. `main` shows the execution order. Keep parsing, validation, preparation,
execution and verification separate. Document contracts and non-obvious safety
constraints, not every shell statement.

Node test files register tests with `node:test`; they are not command runners and
do not need an artificial `main`. The production smoke runner uses `async main()`.
The launcher is self-contained so it also works through `curl | bash`: registry
mode must not source repository files or require a checkout.

## The launcher

`run-dashboard.sh` owns deployment validation and Docker launch argument construction.
The installed `devharbour` command calls it for managed deployment; direct
launcher usage remains supported as described below.

- Default (registry) mode pulls the selected image and runs it attached as
  `devharbour`, with the `devharbour_data` and `devharbour_history` named volumes (or the old
  `dashboard_data` and `ddash_zsh_data` volumes when they exist).
  Ctrl+C stops the container; the volumes persist.
- `--build` builds this checkout with Docker Buildx, loads the image, creates a
  uniquely named `devharbour-local-*` test instance on host loopback (unless
  `--name` is supplied), waits for the image healthcheck,
  and checks HTTP responses inside the container. Containers and volumes remain
  on success or failure for inspection. It never publishes an image or replaces
  another instance.

All deployment inputs are explicit CLI flags. Both modes require `--host-user`,
`--host-uid`, `--host-gid`, `--host-home` and `--ssh-agent-socket`. There is no
fallback to host `SSH_AUTH_SOCK`, `SUDO_USER`, `HOSTNAME`, `USER`, `HOME` or exported
`HOST_*` configuration. Optional `--host-name NAME` defaults to unset.

The selected agent is mounted at the same absolute path in DevHarbour. The script
sets the standard `SSH_AUTH_SOCK` variable inside the container from the socket
argument. Startup checks agent connectivity as the non-root operator. This
internal environment variable is not an implicit launcher input.

Common flags:

| Flag                                             | Meaning                                                                                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--host-user NAME`                               | Required non-root Docker-host operator name.                                                                                                           |
| `--host-uid UID`                                 | Required Docker-host operator UID.                                                                                                                     |
| `--host-gid GID`                                 | Required Docker-host operator primary GID.                                                                                                             |
| `--host-home PATH`                               | Required canonical absolute Docker-host operator home.                                                                                                 |
| `--ssh-agent-socket PATH`                        | Optional existing Docker-host SSH agent socket.                                                                                                        |
| `--host-name NAME`                               | Optional host label; defaults to unset, not host HOSTNAME.                                                                                             |
| `--workspace PATH`                               | Workspace bind, source and target identical. Registry default `HOST_HOME/devharbour-workspaces`, build default `HOST_HOME/ddash-production-workspace`. |
| `--socket PATH`                                  | Docker-host socket (default `/var/run/docker.sock`).                                                                                                   |
| `--port N`                                       | Published host port (registry default 3000, build default 3001).                                                                                       |
| `--bind-address ADDR`                            | Registry-mode publication address (default `127.0.0.1`). Build mode stays loopback-only.                                                               |
| `--origin URL`                                   | External HTTP(S) origin, forwarded only when set.                                                                                                      |
| `--password VALUE`                               | Explicit password (visible in process lists; prefer the file or prompt).                                                                               |
| `--password-file PATH`                           | Read the password from a file, trimming one trailing newline.                                                                                          |
| `--env-file PATH`                                | Extend the container environment from a Docker env file; repeatable in both modes.                                                                     |
| `--bootstrap`                                    | Enable the dev-bootstrap startup hook. Omit the flag to keep it disabled.                                                                              |
| `--ssh-known-hosts PATH`                         | One trusted known_hosts file, mounted read-only in the dashboard. No key-directory mount.                                                              |
| `--no-create-workspace`                          | Skip local workspace creation for remote daemons.                                                                                                      |
| `--non-interactive`                              | Disable all prompts; requires `--password` or `--password-file`.                                                                                       |
| `--gateway`, `--gateway-host`, `--gateway-ports` | Opt-in service-gateway passthroughs.                                                                                                                   |
| `--vscode-ssh-host VALUE`                        | `VSCODE_SSH_HOST` passthrough.                                                                                                                         |
| `--image REF`                                    | Registry mode only: image reference.                                                                                                                   |
| `--platform`, `--name`, `--health-timeout`       | Build mode only. Cross-mode flags fail with clear errors.                                                                                              |

`--no-bootstrap`, `--ssh-dir` and `--no-ssh-dir` have been removed. They fail with
migration guidance rather than silently changing behavior. `--help` needs none
of the required deployment arguments.

Example with literal values (replace them with your actual host values):

```bash
bash scripts/run-dashboard.sh --build \
  --host-user axel --host-uid 1000 --host-gid 1000 --host-home /home/axel \
  --ssh-agent-socket /run/user/1000/ssh-agent.socket \
  --host-name development-host \
  --workspace /home/axel/git.workspaces
```

Callers may choose to expand values explicitly, such as
`--ssh-agent-socket "$SSH_AUTH_SOCK"`. The launcher itself never reads that host
variable. Missing arguments fail even when the old host variables are set.

`tern-dev-bootstrap.sh` lives in `plugins/` in the repository. The Dockerfile copies
it to `/opt/dashboard/plugins/`, and the entrypoint selects bundled hooks from
that directory; operator-supplied hooks stay under `/docker-entrypoint.d/`. The
hook command interface is unchanged: `docker run image dev-bootstrap`.

## Additional container environment

Use `--env-file` to provide variables that `devcontainer.json` references through
`${localEnv:NAME}`. The Dev Containers CLI runs inside the dashboard container,
so its local environment is the dashboard's environment, not the Docker host's.
The existing terminal environment filter still removes dashboard credentials,
`VSCODE_*` variables and editor launch hooks from child processes.

```bash
bash scripts/run-dashboard.sh --build \
  --host-user axel --host-uid 1000 --host-gid 1000 --host-home /home/axel \
  --ssh-agent-socket /run/user/1000/ssh-agent.socket \
  --env-file /home/axel/.config/devcontainer-dashboard/development.env
```

Example file:

```text
GITLAB_USER=operator
ARTIFACT_REPOSITORY=https://artifacts.example.test
```

The file is read by the Docker client on the machine running the launcher. It is
not a Docker-host bind source, mounted into the container, or passed to the image
build. Relative paths resolve from the launcher's initial working directory,
including in build mode. Paths with spaces are supported when quoted.
Missing, unreadable and non-regular files fail before prompts or Docker calls.

Docker parses the file: use `NAME=value`, blank lines and `#` comment lines.
Values are literal, not shell expressions: do not use `export`, shell quoting,
command substitution or `${...}` expansion. A bare `NAME` asks Docker to copy
that variable from the Docker client's exported environment. Prefer explicit
`NAME=value` entries for reproducibility. The launcher never sources the file.

Repeat `--env-file` to layer files in argument order; later files take precedence.
Explicit container environment entries generated by the launcher take precedence
over all files, including the password, required identity, workspace root,
selected agent socket and optional host-name label. An env file cannot supply or
replace required launcher arguments. Variables without a launcher-generated
override can change application behavior, so review the file as trusted runtime
configuration.

Protect files that contain secrets and keep them out of version control. The
launcher does not print file contents or put their values into Docker arguments,
but Docker stores container environment values in its metadata. Dashboard
operators, container processes and Docker administrators can access them. Child
commands can also print them; this feature is not a secret store. Recreate the
container after changing an env file; restarting it does not reload the file.

## Identity and resources

Supply all four `--host-user`, `--host-uid`, `--host-gid` and `--host-home` values.
There is no automatic account selection, including under sudo. Root UID/GID,
missing/partial identity, system home paths, traversal and noncanonical home
spellings are rejected. The entrypoint also checks actual home symlinks and
account collisions inside the container.

For remote daemons and launchers inside another container, arguments must describe
the Docker host. Do not assume the launcher's filesystem is the daemon host's
filesystem. Use `--no-create-workspace` to avoid local directory creation and
provision the workspace on the daemon host separately. This flag does not add
remote-daemon support to the application: it still needs a host Unix socket
mounted at `/var/run/docker.sock`. `--socket` selects that bind source. The SSH
agent contract requires an actual daemon-host source path too, not a socket
private to an outer VS Code container.

Workspace paths stay identical on both sides. Docker `--mount` rejects missing
bind sources on the daemon host. No SSH directory is created to satisfy a mount.
Local directory existence is not used as proof that a remote daemon can bind it.
Docker's diagnostic identifies its missing source; build mode adds guidance when
container creation fails.

Keep `/data` and `/dashboard-history` for dashboard-owned named volumes only.
Keep the existing volume names when upgrading. Do not mount a host workspace,
SSH directory or home under these storage targets. The home itself is private to
the container; selected resource subdirectories can be mounted read-only.

## Bootstrap and SSH

Bootstrap is off by default. Add `--bootstrap` to enable the bundled hook; omit it
to disable. Every run prints `dev-bootstrap: 0` or `1`. There is no negative
bootstrap flag.

Pass the existing Docker-host agent with `--ssh-agent-socket PATH`. The entrypoint
verifies it as the operator before running hooks. A reachable agent with no loaded
identities is permitted; missing or inaccessible agents are not. Private keys and
the host `.ssh` directory are never mounted by the launcher.

```bash
bash scripts/run-dashboard.sh --build --bootstrap \
  --host-user axel --host-uid 1000 --host-gid 1000 --host-home /home/axel \
  --ssh-agent-socket /run/user/1000/ssh-agent.socket \
  --ssh-known-hosts /home/axel/.ssh/known_hosts
```

`--ssh-known-hosts` mounts only that trusted file at `/etc/ssh/ssh_known_hosts` in
the dashboard. It provides host-key trust for dashboard Git/bootstrap, not managed
devcontainers automatically. Supply trust separately in their images or explicit
known_hosts-only configuration. Default bootstrap SSH uses BatchMode and strict
host-key checking. Do not trust unauthenticated keyscan output.

Build/rebuild actions forward the same selected agent into the devcontainer,
set container and remote environments, and verify access as its remote user.
The target image needs a POSIX shell and `ssh-add`. Existing containers require
an explicit rebuild to add a socket mount. No socket permissions are changed.
Changing the socket path requires recreation, not rebuilding the dashboard image.
Same-path restart/remount behavior after inode replacement still needs runtime
validation. See [SSH-AGENT.md](../SSH-AGENT.md) for the full contract and checklist.

Use an available port. Build mode creates a new instance, not an update to the
old one. The selected hook fails startup if credentials are unavailable, cloning
fails, the installer is broken, or no shim is installed. An existing checkout is
reinstalled and can require GitLab access because its installer performs a pull.
Host SSH files are never rewritten. The provider installer creates
`~/.local/bin/devbootstrap`; the entrypoint includes that directory on PATH for
hooks, the server, terminals and builds.

Bootstrap resides in the container-private home, not a named volume. A newly
created container needs installation again. Do not assume a previous container's
writable layer or an old `/home/ddash/.devbootstrap` was migrated. Keep old
containers until you have preserved required state.

## Unattended use

`--non-interactive` disables all prompts and requires `--password` or
`--password-file`. Identity and socket arguments are still required. The workspace
then defaults per mode without prompting; the registry-mode prompt only runs when
a terminal is available and `--workspace` was not given. `--origin` accepts an
HTTP(S) origin without paths, credentials or invalid ports; leave it unset for
local HTTP. Service-gateway passthroughs are forwarded only when flags are set.

```bash
bash scripts/run-dashboard.sh --non-interactive \
  --host-user axel --host-uid 1000 --host-gid 1000 --host-home /home/axel \
  --ssh-agent-socket /run/user/1000/ssh-agent.socket \
  --password-file /home/axel/.secrets/dashboard-password \
  --workspace /home/axel/devharbour-workspaces
```

The application grants full operator capability; these mounts are not isolation.
Agent forwarding permits authentication/signing while connected. A read-only
socket bind does not restrict that authority.

## Validation

```bash
npm run test:deployment
npm run test:ssh
npm run check
npm run lint
npm run test:unit -- --run
npm run build
npm run build:server
npm run test:production
npm run test:e2e
```

Deployment tests use mocked privileged commands and Docker calls. They cover
required identity and socket arguments, ignored ambient sudo/agent/hostname values,
the rejection matrix, password prompt and file handling, origin and gateway
validation, same-path mounts, mode violations, unattended startup, retained
resources, agent startup diagnostics and password non-disclosure. They do not
prove real privilege dropping, SSH authentication or Docker behavior. `test:ssh`
adds configuration/runner and rebuild regressions, including named configurations
and literal argv. Brain and Tailscale launcher fixtures supply the same explicit
required arguments.

`production-smoke.mjs` tests a compiled server or disposable `SMOKE_BASE_URL`. It
checks health, login, WebSocket authorization and PTY output. Optional
`SMOKE_FIXTURE_WORKSPACE` starts a devcontainer through the authenticated
dashboard build API and waits for that persistent build terminal to exit. It is
not a dry run. Fixture builds require `SMOKE_BASE_URL` and
`SMOKE_FIXTURE_CLEANUP_OWNER=external`. The caller must own sibling-container
cleanup.

`container-smoke.sh` creates its own disposable SSH agent and fixture key,
forwards the socket into the dashboard and a non-root managed devcontainer, and
checks public identities and signing. It mounts no private keys and never uses
or changes the operator's real agent. It requires a native Linux Docker host and
network access, and cleans up only its own resources. Its migration is source-
checked but still requires a recorded Docker integration run. Use the checklist
in [SSH-AGENT.md](../SSH-AGENT.md) for real end-to-end acceptance.

Record the exact revision and commands actually run. A mocked suite passing is not
a successful production build or Docker integration result. Real agent forwarding,
actual Polaris localEnv requirements, persistent-build reconnect/cancellation,
shutdown and volume migration still need appropriate runtime tests. Structured
shell arguments for build paths remain coordinated with issue #11.

## Installed DevHarbour CLI

### Installation and prerequisites

The installer needs Linux, Bash, `curl` and Python 3.9+. The command uses the Python
standard library only; it has no menu dependencies and no virtual environment. The
installer publishes the command files in a versioned private directory and replaces
only its own `devharbour` wrapper. It records the wrapper path in `install.json` in
the data directory.

### Updates

`devharbour update` selects the newest version of the same kind and applies it:

- A published image of the DevHarbour repository moves to `latest`. The command
  pulls the image and replaces a container that runs an older image.
- A source build fetches the selected ref again and builds its newest commit.
- A full image reference of another repository stays as it is. The command pulls it.

Replacement of the container needs the same approval as for other changes.

The command keeps itself at the revision of the selected image. The image carries
the command files in `/app/scripts`. On `start`, `use` and `update`, after the
image is on the host, the command reads these files from a container that is created
and never started. If they differ from the installed files, the command installs
them as a new revision directory, switches the wrapper, and continues as the new
revision. These rules apply:

- Only an installer-managed command syncs. A source checkout and the copy inside
  the image do not change themselves. A change through Settings runs the copy in
  the image; the host command syncs at its next `start`, `use` or `update`.
- An image without the sync function keeps the installed command.
- A failed sync does not stop the start. The command prints a note and continues.
- Only allowlisted regular files are installed, each with a size limit.

### Commands

The command controls one DevHarbour instance and selects its version. Settings live
in the JSON configuration file. Change them in DevHarbour **Settings**, or edit the
file while DevHarbour is stopped. The command has no setting options, and the
commands `setup`, `configure`, `apply` and `build` no longer exist.

| Command                             | Purpose                                                  |
| ----------------------------------- | -------------------------------------------------------- |
| `devharbour` or `devharbour start`  | Start DevHarbour and print its address                   |
| `devharbour stop`                   | Stop DevHarbour. Devcontainers keep running              |
| `devharbour restart`                | Restart DevHarbour. Saved Recreate settings are applied  |
| `devharbour status`, `logs`, `open` | Show state, show the log, open the browser               |
| `devharbour use <version>`          | Run a published image version, or a full image reference |
| `devharbour use --branch <ref>`     | Build and run a source branch, tag or commit             |
| `devharbour reset-password`         | Print a new one-time link that sets the login password   |

| Option              | Purpose                                                                         |
| ------------------- | ------------------------------------------------------------------------------- |
| `--config PATH`     | Configuration file of the instance (default `~/.config/devharbour/config.json`) |
| `--non-interactive` | Never ask. An action that needs approval is refused                             |
| `--replace`         | Approve a restart or the replacement of the container; volumes stay             |
| `--adopt`           | Approve reuse of reviewed retained volumes or a legacy container                |
| `--allow-exposure`  | Approve newly enabled remote access, Tailscale or public MCP access             |
| `--rebuild`         | Build the selected source again                                                 |

### First start

Without a configuration file, `devharbour` starts without a question:

- The operator identity is the current non-root user.
- The web port is 3000, or the next free port. The command saves the selected port.
  A later start uses the saved port and reports a conflict.
- The SSH agent is connected when exactly one trusted host agent exists (see
  [Host SSH-agent discovery](#host-ssh-agent-discovery)). Otherwise DevHarbour starts
  without an agent. A forwarded `SSH_AUTH_SOCK` is never used.
- The first password is random and unknown to everyone. The command prints a link
  `http://127.0.0.1:<port>/setup#<code>`. The page sets the login password. The
  code works once and for 24 hours, and ten wrong codes remove it. Only the digest
  of the code is stored, in `config.json.setup.json`. When the first start fails
  after the configuration is saved, the marker `config.json.setup-pending` stays, and
  the next successful start prints the link.
- The command prints one line for each completed step, then the address to open.
  It prints the saved settings only before it asks for an approval.

### Source builds

`devharbour use --branch <ref>` clones the DevHarbour repository into the data
directory, resolves the ref to a commit, and builds the image before it replaces the
container. The running DevHarbour keeps running during the build. A failed build
changes nothing. `devharbour use latest` selects the published image again. Settings,
**Version** offers the same choice with a menu of the published versions and a menu
of the branches and tags.

#### Host SSH-agent discovery

The first start looks for an agent only at stable provider paths below the runtime
directory and the home directory of the operator. It checks the socket owner, the
peer process and the SSH identities protocol. It never requests a signature, loads a
key, changes a socket mode or starts an agent. It ignores `SSH_AUTH_SOCK`, because a
forwarded agent belongs to another computer.

### Version 1 JSON schema

The default path is `${XDG_CONFIG_HOME:-$HOME/.config}/devharbour/config.json`.
Override it with `--config PATH` on any command. The four top-level fields below are
required. An optional `source` object selects managed image preparation; unknown
fields, unknown setting keys and unsupported versions fail.

```json
{
	"schemaVersion": 1,
	"instanceName": "devharbour",
	"restartPolicy": "always",
	"settings": {
		"host-user": "operator",
		"host-uid": 1000,
		"host-gid": 1000,
		"host-home": "/home/operator",
		"ssh-agent-socket": "/run/user/1000/ssh-agent.socket",
		"workspace": "/home/operator/workspaces",
		"password-file": "dashboard-password",
		"port": 3000,
		"bootstrap": false,
		"env-file": ["development.env"]
	}
}
```

Optional source metadata (existing schema-1 configs without it remain valid):

```json
"source": {
  "mode": "build",
  "ref": "main",
  "checkout": "/home/operator/.local/share/devharbour/source/<commit>",
  "revision": "<full 40-character commit SHA>"
}
```

`mode` is `published` or `build`. `ref` is the requested Git ref. Successful source
preparation records `checkout` and resolved `revision`; future runs stay pinned.
`devharbour use --branch REF` clears the old resolution to request another ref.
All source fields are non-secret metadata. Existing checkout origins/content and
revisions are verified before building. Managed local images save their immutable
image ID in `settings.image` after successful build, before the instance lifecycle.

- `schemaVersion` is the integer `1`.
- `instanceName` defaults to `devharbour` and is an immutable lowercase container
  name (letters, digits, dot, underscore or hyphen; 1 to 80 characters, starting
  with a letter or digit). The one exception is the explicit, save-only legacy
  migration below. Select a new config and instance name for an extra instance.
- `restartPolicy` is `always`, `unless-stopped`, `on-failure` or `no`. The default
  `always` matches the policy proposed in PR #43. With `always`, a manual stop does
  not keep an instance stopped through Docker restart. The direct launcher remains
  unchanged outside its new managed path; coordinate PR #43 when it merges.
- `settings` uses launcher flag names without `--`. Ports, UID/GID and readiness
  timeout are JSON integers, optional switches are booleans, `env-file` is a list
  of strings, and the remaining settings are nonempty strings. Required settings
  are host-user, host-uid, host-gid, host-home, ssh-agent-socket and password-file.
  Launcher validators enforce actual ranges, origins and feature combinations.
- Defaults are dashboard port 3000, AI port 3002, loopback binding, the existing
  `latest` image reference and `/var/run/docker.sock`. Workspace defaults to
  `host-home/devharbour-workspaces` (the separate build default uses
  `ddash-production-workspace`). Advanced integrations are off by default.
  An explicit `workspace` path is unchanged. To keep a previous implicit path,
  set `workspace` to that absolute path in Settings or the configuration file before applying.
  Changing the default does not move any repositories.

Relative file and bind-source paths resolve against the config directory, not the
shell's current directory. They are not shell expressions; `~`, `$VAR` and command
substitutions are not expanded. An absolute Docker-host path names a path on that
host even when the CLI runs elsewhere. Password/env files are client-local inputs;
agent, known_hosts, workspace, Docker, Tailscale and Brain-token binds are host
inputs. The application still requires the supported Docker-host socket model;
this CLI does not add generic remote-daemon support. Guided setup defaults to this machine, but still asks the operator to confirm
the host identity values before passing them explicitly to the launcher. For another host it disables local workspace creation.

### Private files and unattended use

Config directories must be owned by the CLI user, non-symlink directories and mode 0700. Config, lock, last-applied state and password files are private (0600).
Existing insecure files/directories fail with guidance; the CLI does not chmod
unrelated host paths. Config writes are atomic and synced, and a per-config lock
rejects concurrent CLI updates. Failed validation/cancelled setup preserves prior
configuration. Never hand-edit files while the CLI is running.

Password values and Brain tokens are never written to configuration JSON. The
login password is set in the browser and stored in a separate private file. Env files are trusted Docker runtime inputs,
not a secret store. Protect them separately. Docker administrators and privileged
container processes can still inspect runtime environment values.

For an unattended installation, write the configuration file first, then start:

```bash
install -d -m 700 "$HOME/.config/devharbour"
# Create config.json and the password file here with mode 0600. The password file
# is named by settings."password-file" in config.json.
devharbour --non-interactive
```

`--non-interactive` never opens a terminal. Missing required inputs or approval
fail instead. `--allow-exposure` explicitly approves a newly enabled remote
bind/origin, Tailscale socket or public Brain Funnel configuration. Those remain
opt-in. No container receives a Brain grant during CLI setup. A saved agent socket
is revalidated as the configured operator, including supplementary groups, on
reuse. Empty agents and unreachable agents have different diagnostics. Update a
stale socket path explicitly; no replacement agent, permission relaxation or
private-key mount is used.

### Container ownership, replacement and adoption

The CLI labels the container with a hash of its absolute config path and a desired
configuration fingerprint. The fingerprint also includes password/env-file
content hashes so changed credentials require reconfiguration. It never includes
plaintext values in labels or output. Moving/copying a config does not implicitly
transfer ownership. A healthy unchanged instance is left running, and a stopped
unchanged instance is started rather than recreated.

Recreation displays field-level changes and changed input-file paths, then asks
for approval. `--replace` is explicit unattended authorization for the exact owned
container, not for another installation. The CLI verifies the container identity
again before stopping/removing it, does not remove volumes, and refuses volumes
attached to other containers. Writable-layer data is lost during replacement.
Image-pull/startup failures after replacement can leave no running instance;
retained volumes remain for recovery. This is not transactional deployment or
rollback. Config is saved before deployment, and a failure says so without claiming
readiness. `<config>.state.json` records last-applied settings only after the
production readiness, Docker socket and SSH-agent checks succeed.

An unlabelled legacy container is not silently adopted. To adopt it, review its
name, image and mounts, then explicitly use `--adopt --replace`. Its `/data`,
`/dashboard-history` and `/dashboard-ai` named-volume mappings must match the
requested instance exactly. Retained orphan volumes also need explicit adoption;
use `--adopt` with a terminal approval, or `--adopt --replace` unattended. Volumes
attached to another container are refused even with adoption. The default instance
uses `devharbour_data`, `devharbour_history` and `devharbour_ai`. It keeps an old volume
(`dashboard_data`, `ddash_zsh_data`, `dashboard_ai`) while that volume exists and the
new name does not; DevHarbour never copies or renames a volume. Extra named
instances use `<name>-data`, `<name>-history` and `<name>-ai`. An explicit
`ai-state-volume` retains the existing launcher override.

#### Migrate the legacy default name

New configurations use `devharbour`. Existing saved configurations are not
rewritten on installation or ordinary runs. Both `devharbour` and the legacy
`devcontainer-dashboard` default map to the same three retained volumes above.
Repository/image references, MCP identifiers and storage keys are unchanged.
Custom instance names remain immutable and keep separate volume mappings.

1. Reinstall the CLI from the updated branch or commit.
2. Back up the saved configuration and review the old container's mounts and
   writable-layer data before any container removal.
3. Stop the old instance. In the configuration file, change `instanceName` from
   `devcontainer-dashboard` to `devharbour`. Change nothing else.
4. Separately review the old container's retirement. A stopped container still
   holds its volumes. Remove it only after preserving required writable-layer
   data, without removing the retained volumes. The CLI does not do this as part
   of the name change and will refuse shared volumes while it still exists.
5. Run `devharbour --adopt` and approve reuse of the reviewed retained volumes.
   New container creation is separate from the save-only configuration change.

The name change does not rename a Docker container, touch another installation, delete state,
change credentials or copy data. Last-applied state remains unchanged until a
successful subsequent launch. A collision with an existing `devharbour` container
still follows the normal ownership and explicit adoption/replacement checks.

The CLI does not provision host boot ordering, update without a command, delete
installation data, or silently rebuild a devcontainer. Existing direct launcher
flags remain supported. The new `--validate-only` path checks explicit settings
without reading credentials, creating workspaces, prompting or accessing Docker.
The `--managed-*` options are integration arguments for the CLI: they reuse the
same argument builder and refuse an existing container name.

### Validation limits

Run `npm run test:cli` for isolated config, installer, PTY, failure-path and mocked
Docker regressions. The suite requires Python 3.9+, Bash, util-linux `script`, and
OpenSSH `ssh-agent` for an empty disposable agent fixture; it never uses the
operator's agent or keys. Discovery tests also use disposable Unix sockets with
controlled peer-provider metadata. These do not prove real Docker mounts, SSH authentication,
image compatibility, production WebSockets or restart behavior. Real-Docker
acceptance must use disposable resources, never existing operator data.

### Browser Settings integration

The managed launcher accepts internal `--managed-config PATH`. It mounts the
containing private directory read-write at the same absolute path and sets
`DEVHARBOUR_CONFIG` explicitly, overriding any env-file or inherited value.
Do not bind a single config file: atomic renames must remain visible. The
configuration ownership label remains based on the canonical host config path.
Changing deployment fingerprints requires one reviewed recreation to add the mount.
Direct and isolated launches leave Settings disabled unless explicitly configured.

The production image copies the Python Settings bridge and shared schema. The
Node settings API invokes the fixed script using bounded stdin and literal argv.
The bridge shares the host CLI flock, schema and no-Docker launcher validator.
No additional Python packages are needed.

`GET /api/settings` returns redacted desired configuration, schema metadata, an
editor revision and pending-apply status. Same-origin authenticated POST operations
save config, replace a password, or update the managed environment file. A stale
revision is refused. APIs never return password/token/environment-secret values.
Unknown environment variables are treated as secret. Input edits use copy-on-write
files and an atomic config-reference update; prior files remain for recovery.
Environment editing removes duplicate assignments of an updated key so Docker's
last-value precedence cannot shadow the requested value.

Each setting has one apply policy in the schema (`x-apply`): `live` or `recreate`.
A save applies the live changes at once. When every change is live, the last-applied
state advances and nothing stays pending. `restart` and the browser review compare
exposure with the last-applied deployment, then use the exact-container replacement
review. `open` uses the last successfully applied address.

Validation commands for this feature:

```bash
npm run test:settings
npm run check
npm run build
npm run build:server
npm run test:settings:production
```

The Settings regression suite uses disposable private files and no Docker daemon.
The production acceptance script starts the built custom server on a free port,
uses a disposable config and Playwright Chromium, and stops only its own child.
Neither proves real Docker mount/recreation, Tailscale or native-host discovery.

# First start, managed Settings and apply policies

## Purpose and scope

DevHarbour starts a local managed instance with one host command and no question.
The operator then configures the instance in the browser. The host command and the
browser use the same host configuration file. A managed instance records desired
settings separately from the settings that it has applied.

## Behavior

### First start

- `devharbour` with no argument starts a new installation on loopback. It uses port
  `3000` when that port is free, otherwise the next free port. The selected port is saved.
- The first start does not ask for a password. The command creates a random
  password and prints a one-time setup link. The `/setup` page lets the operator
  set the login password. The link works once, expires after 24 hours and is
  removed after 10 wrong codes. `devharbour reset-password` prints a new link.
  The page shows the heading, the two password fields and the defaults that the
  first start selected (reach, workspace folder, SSH agent, Tailscale). The
  defaults show only while a setup code is pending. When the first start fails
  after it saved the configuration, the next successful start prints the link.
- The installer and the command print one check-mark line for each completed
  step and then the one next action: the command to run, or the address to open.
  The command prints the saved settings only before it asks for an approval.
- Local Workspaces has one **New workspace** button in its title row. Its menu
  offers **Empty workspace** (a folder name, created in place) and **Complete
  solution** (guided setup), or **Install Dev Bootstrap** when the tool is not
  installed. The Dev Bootstrap strip has no **New workspace** button and shows
  only when the tool is installed.
- The first start connects the SSH agent only when exactly one trusted agent
  exists. Otherwise the instance starts without an SSH agent. Optional
  integrations stay off. A port conflict on a saved port, an unsupported Docker
  context or another missing prerequisite must lead to actionable guidance.
- **Home** without a workspace shows one confirmation that setup is complete and
  one next step: create a workspace folder, then clone a repository into it. When
  no bootstrap tool is installed, Home also offers the Dev Bootstrap install.
  Home does not show a setup checklist.

### Host command

- The command controls the instance and selects the version: `start`, `stop`,
  `restart`, `status`, `logs`, `open`, `use` and `reset-password`.
  `devharbour use <version>` selects a registry image version.
  `devharbour use --branch <ref>` selects a local build of a source ref.
- The command has no option that duplicates a setting of the configuration file.
  The remaining options are approvals and control: `--config`, `--branch`,
  `--rebuild`, `--non-interactive`, `--replace`, `--adopt` and `--allow-exposure`.
- `devharbour restart` applies saved **Recreate** settings. Unattended scripts
  write settings to the configuration file before they call the command.

### Settings in the browser

- On desktop, **Settings** opens in the main area at `/apps/devharbour/settings`,
  with the DevHarbour header and navigation in place. The phone layout keeps
  `/settings` as a page. Desktop requests for `/settings` redirect to the main area.
- Settings has the sections General, Access, Tailscale, Workspace and SSH,
  Devcontainers, AI and MCP, Version and Config file. `?section=<name>` opens a section.
- The section menu uses the selection style of the main DevHarbour menu: a tinted
  pill with a fine outline, no side border.
- In the main area, Settings uses the type scale, controls, buttons and cards of
  the DevHarbour desktop. The phone layout keeps larger controls.
- The configuration file shows only in the Config file section, with the changed
  lines of a draft marked. No other section shows it.
- Every setting has a label, an explanation of its purpose and exactly one apply
  pill. The explanation and the apply policy come from the shared schema
  (`description` and `x-apply` in `scripts/devharbour.schema.json`). Do not show an
  apply policy as plain text.
- Direct deployments without a managed configuration mount do not create a new
  configuration from the browser. The UI shows that managed Settings is unavailable.
- The page distinguishes credentials from ordinary values and desired settings
  from applied state. A stale editor cannot replace configuration saved more
  recently by another writer.

### Apply policies

| Pill         | Meaning                                                              |
| ------------ | -------------------------------------------------------------------- |
| **Live**     | Save applies the value to the running instance. Nothing restarts.    |
| **Recreate** | Save records the value. The value applies when DevHarbour recreates. |

Live settings are the login password, the restart policy, the host label, the VS
Code SSH host and the startup wait. A password change ends the other login
sessions. All other settings use **Recreate**. There is no restart-only policy.

### Save or apply

1. **Save** writes desired settings. Live settings apply at once and are recorded
   as applied. Recreate settings stay pending; a pending banner identifies them.
2. **Save & recreate** reviews new edits. **Review and recreate** reviews settings
   already saved. On the host, `devharbour restart` does the same.
3. The browser review validates the candidate. Its approval expires and is bound
   to the reviewed input revision and exact owned container. Stale or duplicate
   requests are refused. Increased exposure needs a separate explicit approval.
4. An independent helper runs the host command to apply the reviewed change. It
   prepares the image before replacing the container and rechecks the target and
   revision. Browser disconnect does not cancel the apply operation.
5. The operation records redacted progress and the outcome. Last-applied state
   advances only after readiness. Failure leaves desired settings saved but not
   applied. Use the reported recovery guidance or retry from the host.

Recreation retains named volumes but replaces the writable container layer and
ends dashboard login sessions, Brain grants, and dashboard-owned terminal
processes. Separate Dev Containers normally remain running. Sign in again after
recreation. A port or origin change can require a new URL.

### Version

The Version section selects a registry image or a local build. Both choices use
the Git ref menu of the workspace repositories: a search field, **Fetch**, and
rows with the age of each entry, newest first.

- For a registry image, the menu lists the published versions of the DevHarbour
  image (`/api/settings/image-tags`). The date of a version is the creation date
  of its image. `latest` shows before the version that it points to.
- For a local build, the menu lists the branches and the tags of the DevHarbour
  repository (`/api/settings/source-refs`). DevHarbour reads them into a small
  mirror that holds only the tip commit of each ref, and fetches again when the
  last fetch is older than 10 minutes.
- **Fetch** reads the list again (`POST` to the same route).
- The menu offers the typed search text as a value that is not in the list: a
  commit for a local build, a full image reference for a registry image.
- When a list cannot be read, the menu shows the reason and still accepts a
  typed value. An opened menu scrolls into view.

For managed branch builds, see [Update a managed DevHarbour branch](branch_updates.md).

### Guided Tailscale

- The Tailscale section shows four checks before the operator turns Tailscale
  access on: Tailscale runs on this host, this host is signed in, the operator
  account can manage Tailscale without sudo, and HTTPS certificates are on for
  the tailnet. A failed
  check shows the reason and the exact command or link that corrects it.
- Serve permission is the Tailscale operator setting of the host
  (`sudo tailscale set --operator=<user>`). It is not a Unix group. DevHarbour
  shows the command; the operator runs it once on the host.
- With Tailscale access on, DevHarbour serves its own port on the HTTPS port of
  its origin (443 by default) when it starts, and removes that route when it
  stops. The operator does not run `tailscale serve` for DevHarbour.
- DevHarbour records the routes that it created in `/data/dashboard-serve.json`.
  It changes and removes only those routes. It never replaces or removes a route
  that the operator created.
- The section lists everything that the host serves and funnels through
  Tailscale: address, target, whether the route is tailnet-only or public
  (Funnel), and whether DevHarbour or the operator owns it (`/api/tailscale`).

## Interfaces and constraints

- The [Settings API](../../src/routes/api/settings/) uses a fixed
  [server bridge](../../src/lib/server/settings.ts) and
  [Python Settings bridge](../../scripts/devharbour_settings.py). The
  [apply API](../../src/routes/api/settings/apply/) reviews, queues, and reports
  progress for the [independent helper](../../scripts/devharbour_apply.py).
  [Live settings](../../src/lib/server/liveSettings.ts) apply in the web process.
- The managed config directory is mounted at its canonical host path so atomic
  replacement remains visible. The command and browser share schema validation,
  ownership checks, locking, and atomic writes. Do not silently adopt another
  installation or broaden file permissions.
- Credential read responses and previews show status or redacted references,
  not secret values. Credential replacement is write-only. Environment files
  retain their order. Do not imply that separate file writes are one atomic
  transaction.
- Workspace creation accepts one folder name below the workspace root and no path
  traversal. Clone accepts an HTTPS or SSH repository URL, not a local path.
- Preserve existing saved instance names, schema compatibility, retained volume
  names, and the SSH trust boundary. Enabling MCP does not grant access. Public
  Funnel is an explicit opt-in for the dedicated MCP listener, not the dashboard.
  See [Brain access](../feature_brain_access/feature_specification_brain_access.md).

## Out of scope

DevHarbour does not run `sudo` on the host and does not install Tailscale.
Recreation does not automatically rebuild Dev Containers. There is no automatic
rollback, automatic SSH agent provisioning, or per-user role model. Track future
work on [issue #70](https://github.com/axelthas/devharbour/issues/70).

## Verification

- Check a first start with port `3000` free and with port `3000` in use. Check the
  setup link: one use, expiry, and removal after wrong codes.
- Check that a Live setting applies without a new container, and that a Recreate
  setting stays pending until recreation. Check one pill for each setting.
- Check that a stale save cannot replace a newer edit. Check redaction, managed
  and unmanaged behavior, and authenticated review on desktop and mobile.
- On a host with Tailscale, check each guide state, the automatic route at start,
  its removal at stop, and that an operator route is unchanged.
- On disposable Docker resources, approve recreation, disconnect the browser,
  and verify progress, readiness, retained volumes, and fresh login. Reject an
  expired review and a changed target. Check that failed readiness leaves the
  previous last-applied state unchanged. Mocked Docker and browser fixtures do
  not establish real-Docker or Tailscale acceptance.

# Local workspaces, terminals, and bootstrap

## Purpose and scope

An operator can find repositories in the configured workspace root, run a
bootstrap preset or custom command, and build a Dev Container from a repository
that has a Dev Container configuration. The dashboard displays active operations
with the workspace data.

## Behavior

1. **Local workspaces** lists project folders and their repositories. The server
   combines repository discovery with active bootstrap runs and Dev Container
   builds so that work can appear before it finishes.
2. **Run Bootstrap** starts a run from a preset or a custom command. A run name
   and command are required. A destination is optional for an interactive run.
   When supplied, it must be a simple directory name below the workspace root.
3. **Build & Start** starts a separate tracked build for the selected repository.
   Its progress is visible without holding open the original browser view.
4. A terminal session is independent of a WebSocket viewer. Collapsing the
   drawer, reloading, or disconnecting does not stop the process. Reattach to the
   existing session to resume viewing it. Explicit session close is not the same
   as disconnect. Use the action for that operation to cancel or dismiss it.
5. The **Bootstrap** strip shows the version and the current branch or tag of the
   Dev Bootstrap checkout. Its branch control is the
   [Git ref menu](../feature_git_refs/feature_specification_git_refs.md) of the
   repository rows, without **Pull**. **Update** runs the provider update command
   in a terminal. A dirty checkout asks before a forced checkout. On mobile, the
   Dev Bootstrap page has the ref sheet of a repository page.

## Interfaces and constraints

- `WORKSPACE_ROOT` selects the workspace root. The default in the dashboard
  runtime is `/workspaces`. See the [CLI reference](../../scripts/README.md) for
  the host path and mount contract.
- `PRESETS_FILE` selects the preset file. The default is `/data/presets.json`.
  The presets API supports reading, saving, and deleting presets. Presets require
  a name and command; they can also carry interactive mode and field definitions.
- The [bootstrap provider module](../../src/lib/server/bootstrap.ts) owns provider
  loading and fallback. The [workspace module](../../src/lib/server/workspaces.ts)
  owns discovery. The [shared types](../../src/lib/types.ts) own data shapes.
- See the [workspace](../../src/routes/api/workspaces/),
  [bootstrap run](../../src/routes/api/bootstrap/run/),
  [presets](../../src/routes/api/presets/), and
  [Dev Container build](../../src/routes/api/devcontainer/build/) routes. The
  [custom server](../../src/server.ts) serves the production terminal WebSocket.
- Bootstrap commands are operator-controlled inputs. Use trusted presets and
  providers. Do not use a real operator workspace for validation.

## Guided bootstrap

**Desktop and mobile: implemented.** Design: [guided bootstrap mockup](mockups/guided-bootstrap.md). The implementation is the authority where the two differ.

Desktop screenshots with demo data: [Configure](guided-configure.png), [Review](guided-review.png), [Run](guided-run.png).

The desktop dialog and the mobile screen render the same setup state (`src/lib/guidedSetup.svelte.ts`), so both follow the same rules. On mobile, **Guided setup** on the Dev Bootstrap page opens one pushed screen with the four steps; sheets hold the versions, projects and features. The address of the screen holds the run (`?run=<id>`), so a reload opens the run again. The Dev Bootstrap page lists the guided runs. Mobile asks before it removes a folder.

When the installed Dev Bootstrap answers `devbootstrap api catalog` with schema 1, DevHarbour offers a guided setup. On desktop it is the item **Complete solution** in the **New workspace** menu of Local Workspaces:

1. **Solution.** The list comes from `catalog`. A solution status from the solution metadata is shown and does not block.
2. **Configure.** `describe` returns refs, projects, pinned versions, optional features and defaults. DevHarbour must call it again when the version changes. The configuration repository must stay selected. The folder must be a simple name below the workspace root that is absent or empty.
3. **Review.** `plan` returns the request, effects and warnings. DevHarbour must show them unchanged before the operator starts.
4. **Run.** `apply` runs the unchanged plan. Progress must come from its JSON Lines events. Closing the view must not cancel the run. Cancel sends SIGTERM.
5. **Result.** On `finished`, the workspace appears in Local Workspaces. On `step_failed` or `cancelled`, Dev Bootstrap keeps the files. DevHarbour must remove the folder only when the operator selects Remove folder, and only the folder of that run. On `plan_stale`, nothing was written and DevHarbour must plan again.

A tool without the API keeps the current preset and custom-command behavior. When no tool is installed, the strip and the mobile Dev Bootstrap page offer Install Dev Bootstrap.

## Out of scope

This feature does not define the Dev Container terminal engine switcher or remote
agent access. See [terminal engines](../feature_terminal_engines/feature_specification_terminal_engines.md)
and [Brain access](../feature_brain_access/feature_specification_brain_access.md).

## Verification

1. Discover a test repository with a Dev Container configuration in a disposable
   workspace.
2. Start a bootstrap run and a Dev Container build. Verify that each appears
   with its own progress.
3. Reload while a shell is running. Reopen its viewer and verify that the same
   process and retained output are still available.
4. Cancel a disposable run explicitly. Verify the final state separately from
   the behavior of closing a viewer.
5. Submit an invalid destination. Verify that the server refuses it before a
   run starts.

# Test the proposed branch devcontainer

This exercise starts a disposable fixture. It does not change Artifacts in a running dashboard or use any existing app volume. You need Node.js 22+, a local Docker daemon, and Dev Containers CLI 0.93.0 on `PATH`. Run from a clean checkout of PR #146. For desktop testing, point VS Code at the same Docker daemon.

```sh
node scripts/tests/artifact-branch-devcontainer-smoke.mjs --interactive
```

1. Wait until the script prints the test container ID.
2. In VS Code, use **Dev Containers: Attach to Running Container**. Select that ID.
3. Open `/app`. Append a line to `smoke-edit.txt` and save it.
4. Return to the script and press Enter. It replaces the container and checks that the file kept its contents and the private preview answers again.

Omit `--interactive` to run the checks without an editor. The script checks the Docker settings, writable home, Unix-socket preview and data retention. It does not test the dashboard, code-server or vscode.dev. The test network is intentionally disabled. If desktop VS Code cannot provision its remote server without container egress, record the error rather than loosening the profile.

## Test the dashboard integration

Run the source build from a Docker host using the test-instance command in the [launcher guide](../../scripts/README.md#the-launcher). Give it a fresh name, port and `--ai-state-volume` so it does not open the production Artifacts library. Enable existing local app viewing, or configure the isolated HTTPS service origins, before testing code-server.

1. Create a disposable Web App and start a branch. The first start builds a development image and needs access to the Debian package mirror. Wait for the branch preview.
2. In the branch header, open **Open with → Editor**. Edit a source file under `/app` and verify that the preview updates and **Commit changes** shows the edit.
3. Open the same branch with **Open with → VS Code**. Verify it opens `/app`, not a release or another branch. Use the SSH target setting if the Docker daemon is remote.
4. Pause and resume the branch while an uncommitted edit is present. Verify the edit is still there. An old active branch only switches to the new runner on pause and resume; its source volume is retained.
5. Commit the edit and release it. Verify that the release page runs with the normal fixed runner and remains unchanged when you edit the branch again.

vscode.dev is not enabled for artifact branches. Its current tunnel implementation stores sign-in state in a home directory shared with branch processes and agents. This does not change vscode.dev for regular devcontainers.

## Verify the host checkout

On a Linux Docker host running the dashboard as UID and GID 1000, a new editable branch uses `devharbour-workspaces/artifacts/<artifact-slug>-<id>/<branch>/<repo>`. A volume-backed branch migrates when you pause and resume it. Its previous volume remains as a backup. If a checkout already exists at a path reserved for a new branch, DevHarbour refuses to overwrite it.

- Check `git status` and `git log` from the host checkout. Use **Open with → VS Code on host** to open it over the same SSH target as the container link.
- Edit a source file on the host and verify the running preview sees the edit. The container mounts `.git` read-only; make local Git commits on the host.
- With an old branch, migrate a working copy that has both an edit and a deletion. Verify both changes from the host. Pause and resume again and verify they persist.
- **Commit changes** still reviews source and records the library's commit separately. Local commit objects are not imported or published automatically. Use Git on the host to discard source edits. Removing a library branch does not delete its host checkout.

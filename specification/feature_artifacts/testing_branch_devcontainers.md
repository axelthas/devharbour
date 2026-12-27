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

# Proposed: devcontainers for artifact branches

This proposal is tracked in [#145](https://github.com/axelthas/devharbour/issues/145). It replaces the approach in [#144](https://github.com/axelthas/devharbour/pull/144). This change adds an isolated prototype, not a change to the running Artifacts feature.

## Runtime split

Each editable web app branch has one DevHarbour-managed devcontainer and one private source volume. Prefer reusing its existing labelled `draft-workspace` volume as an explicit `/app` workspace mount. That avoids copying uncommitted files to a host checkout. Keep Git in the dashboard, not in the container. Pages remain unchanged.

Build releases from the reviewed commit with the existing fixed, networkless build process. Run releases with the existing fixed runner. Do not publish a devcontainer image or copy its home, caches, tools or uncommitted files into a release.

## Start and stop

1. Resolve the exact app and branch in DevHarbour. Authorize edits and verify ownership of the recorded volume. A volume name alone is not an ownership check.
2. Generate `devcontainer.json` in a dashboard-owned directory outside artifact source. Use the Dev Containers CLI directly with explicit config and workspace paths. Do not use the ordinary launcher that forwards the host SSH agent. Do not use app-supplied configuration, Features, lifecycle hooks, Compose files, Dockerfiles, mounts or command text.
3. Verify the effective image, identity, user, mounts, capabilities, networking and port bindings before starting the app. Provision only the branch's approved networks; start isolated when none are needed. Use the fixed Vite entry point and private Unix socket. Keep the authenticated preview gateway and HMR path.
4. Open the verified branch workspace in the normal editor flows. Keep the branch grouped under the artifact, not as a separate Home workspace. Gate vscode.dev on configuration, egress and a reviewed sign-in isolation model. A shared writable home is not sufficient isolation from agents.
5. Pause stops preview and editor sessions and revokes branch grants. Preserve source across stop and container replacement. Resume must not fall back to an old runner with active grants. Only delete the volume through the existing confirmed discard/delete flow. Migrate on an explicit resume, not while an agent is still running. If startup fails, keep the volume and report the failure; do not fall back to a different branch.

## Prototype and verification gates

`integrations/artifact-runner/branch-profile.mjs` generates a networkless profile with an explicit Docker volume, a disposable writable home, a read-only root and no host credential mounts. `Dev.Dockerfile` adds a developer toolchain to the trusted runner image for this experiment. Neither file is wired into production. The profile deliberately does not configure preview startup, branch networking, or tunnel sign-in.

- Run the CLI on a disposable branch volume. Inspect the resulting container before executing source. Check for unexpected implicit bind mounts, user changes, image metadata and ports.
- Exercise code-server and desktop VS Code on that exact workspace. Test vscode.dev separately after resolving credential isolation and egress.
- Verify two concurrent branches and preservation of an uncommitted edit across pause/resume and rollout. Verify Vite/HMR, snapshot filters, commit, discard, and reconstruction after a failed start.
- Rebuild and start a release through the existing path. Confirm its container has no dev-only mounts or tooling before replacing the deployed branch path.

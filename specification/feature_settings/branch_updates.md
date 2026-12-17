# Update a managed DevHarbour branch

## Operator flow

1. Select a branch in **Settings → Version** and apply the local build once.
2. Select **Update to branch tip**. DevHarbour reads the remote branch now, not the ref-menu cache. It shows the running and target commit. If they match, it does not queue a worker or restart.
3. Review and approve the exact target commit. The review expires and is bound to the saved configuration, its inputs, and the owned container. The action does not apply pending settings. Tag and SHA selections are pinned; they do not track remote branch tips.
4. An independent worker prepares that commit. The current dashboard stays online. The progress banner distinguishes an app build using the existing image from Docker image preparation. Moving the branch after review does not change the commit that can deploy.
5. The worker stops the owned instance, retains it for rollback, and starts the candidate under the original name. After readiness, it records the new applied commit and removes the stopped predecessor. If launch or readiness fails, it removes only its own candidate and restarts the previous instance. If recovery fails it leaves the predecessor available for host recovery and reports the failure.

## Build contract

- Reuse the exact running image only if it advertises bundle support and the target matches its runtime-input fingerprint. Only changes under `src/` and `static/`, and known documentation paths, can skip the image build. Unknown paths, Dockerfile, lockfile, build configuration, scripts, and runner inputs require the image path. The runner cache keys the runner tree and platform independently.
- The app build uses the runtime image's Node and installed dependencies. It runs as the operator with no network, Docker socket, credentials, workspace or AI volume. It receives only a read-only Git archive and a private output directory. The worker installs the output atomically in a cache scoped to image ID and commit.
- At launch the worker mounts only the bundle at `/app/build`, read-only. The image still owns the entrypoint, runtime dependencies and Settings helper. Existing named volumes are not replaced. Restarting the dashboard ends its login sessions and owned terminal processes, not separate devcontainers.
- The first deployment needs a managed source image that supports this contract. If the running image cannot be matched to its runtime inputs, the next update uses the normal Docker build. Direct unmanaged deployments keep their existing behavior.

## Acceptance checks

- A source-only update with matching inputs performs no Docker Buildx calls. It runs the built candidate with the same image ID and a read-only bundle mount.
- A dependency or runtime change uses the image path. An unchanged runner is reused.
- A moved branch does not change an approved commit. Stale reviews and pending settings cannot queue a branch update. An unchanged tip does not restart.
- A failed build never stops the running instance. A failed candidate restores the prior instance by ID and does not advance the saved or applied commit.

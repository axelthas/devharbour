# Proposed: real Git checkouts for artifact branches

The volume-backed devcontainer in #149 is an intermediate step. Its `/app` contains files exported from a commit, not a Git repository. The library owns a separate bare repository and its release refs. Replace the branch volume with a host checkout without changing the release store or release runners.

## Workspace and editor

- Place each checkout under `<workspace-root>/artifacts/<artifact-slug>/<branch>/<repo-name>`. Persist the chosen path with the app and branch IDs so that display-name changes and collisions cannot redirect a checkout. Resolve and verify ownership before using or mounting the path. Reject paths outside the workspace root and linked path components.
- Create a self-contained Git repository with the artifact history and the exact branch base or saved commit. Do not share the canonical bare repository, object alternates, hooks or credentials with the devcontainer. Do not configure automatic pushes back to the library. Bind only this checkout at `/app` as the non-root project user.
- Store the generated devcontainer config outside the editable checkout. Keep preview on the existing private socket. Offer the standard Remote SSH devcontainer link using the host checkout and the exact trusted config path. Also offer opening the host checkout directly when the devcontainer is stopped.

## Commit and release boundary

Treat the checkout's Git metadata and source as developer-controlled. DevHarbour must not execute checkout-provided hooks, filters, config includes or lifecycle commands on the host. A local commit is not a release. Provide an explicit, reviewed import into the library, using checked source and validated commit lineage. Keep that import separate from Save version and Publish. If the checkout diverges from the last reviewed commit, report the conflict and preserve both sides rather than resetting the checkout.

## Migration and verification

Seed a temporary checkout at the exact saved commit or branch base. During an explicit pause/resume, copy uncommitted source changes from the existing volume using the current source policy, including deletions. Verify the result and persist the new path before changing the branch to the bind mount. Keep the original volume until migration is verified. If any step fails, preserve the old working copy and report the error.

Test two branches with independent histories, Remote SSH and local opens, a working copy that contains both edits and deletions during migration, failed resume and migration rollback, and a release that stays unchanged after later local commits. Leave Pages and published runner profiles unchanged.

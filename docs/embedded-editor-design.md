# Embedded editor: one code-server per DevHarbour instance

**Proposed.** This is a design decision and a validation plan, not shipped behavior.

## Decision

Use Coder's standalone `code-server` as the first editor backend. Run one pinned, non-root companion container per DevHarbour deployment. Mount the configured host workspace root at a consistent editor path and persist editor settings and extensions in a dedicated volume. Do not install an editor server in any project devcontainer. Do not require the Coder workspace platform.

[Coding with code-server](https://coder.com/docs/workspaces/workspace-access/code-server) gives us documented reverse proxy support, path-based routing fixes, a health endpoint and Open VSX. Test the extensions we actually need; do not assume Microsoft Marketplace parity. [OpenVSCode Server](https://github.com/gitpod-io/openvscode-server) is an MIT-licensed fallback with connection-token support; its stock Docker image starts without a connection token, and switching to it does not solve container-aware tooling. Microsoft [VS Code Server](https://code.visualstudio.com/docs/remote/vscode-server) is a different product. Its [Remote Development FAQ](https://code.visualstudio.com/docs/remote/faq) limits use by other clients and explains where workspace extensions run. Keep the current desktop launch as the route to full VS Code Remote Development.

## Edit shared files; run commands where they belong

| Target | Launch behavior | Execution environment |
| --- | --- | --- |
| Local repository under the configured workspace root | Open the existing checkout in Editor, even when no devcontainer exists or runs. | The editor terminal and workspace extensions run in the editor companion. |
| Devcontainer with a verified bind mount of that checkout | Open the same files in the same editor. Offer **Open container terminal** through DevHarbour. | The DevHarbour terminal runs in the selected devcontainer. Editor extensions and built-in tasks still run in the companion. |
| Named-volume, container-layer, or unverified workspace | Explain that the checkout is not shared with Editor. Offer existing container actions. | Do not silently open a different checkout. Do not copy or sync files. |

The current [workspace scanner](../src/lib/server/workspaces.ts) discovers Git checkouts under `<workspace-root>/<project>/<repository>` and can list repos without a devcontainer config. Use that inventory, not an unrestricted filesystem browser in DevHarbour. Resolve editor launches on the server. For a container launch, use live mount inspection to map the canonical host checkout to the container work directory. Reuse the longest matching bind-mount rule where appropriate and reject shadowed or ambiguous mappings. With multiple containers for a checkout, use the one the operator selected; do not guess. A stopped container does not stop local editing.

The [Coder remote-extensions tracker](https://github.com/coder/code-server/issues/1315) does not provide a supported Dev Containers attach path. Microsoft's [Dev Containers FAQ](https://code.visualstudio.com/docs/devcontainers/faq) describes a VS Code Server in the target container. A shared mount does not share toolchains, environment variables, generated headers outside that mount, language servers, or debuggers. For C++, treat clangd and `compile_commands.json` paths as a separate acceptance question: a successful build inside a devcontainer does not prove IntelliSense works in the companion.

## DevHarbour integration

- Add an **Editor** dock entry and **Open in Editor** to the existing workspace actions. Keep project-specific navigation and a validated new-tab fallback. Mark the editor runtime and the container terminal clearly so the operator can tell where commands run.
- Start the companion as an opt-in managed service. Match the operator UID/GID and verify that writes do not change checkout ownership. Pin the image, keep state separate from DevHarbour's AI volume, and do not mount the Docker socket, SSH agent, host home, or DevHarbour secrets. An extension can read or change every checkout mounted in that companion; workspace selection is not isolation.
- Follow the [desktop app shell's isolated-origin policy](../specification/feature_app_shell/feature_specification_app_shell.md). Reuse the shell and frame lifecycle, not arbitrary Docker port discovery. Expose the editor through a fixed private upstream and an authenticated isolated HTTPS viewer. Authorize HTTP and WebSocket access without forwarding dashboard session cookies to code-server. Validate the editor origin, enforce approved frame parents, and close active connections on logout or expiry. Never publish the raw unauthenticated upstream. Keep any editor port proxy disabled unless separately reviewed. If isolated embedding is unavailable, offer only an authenticated, validated new-tab destination or an actionable unavailable state.

## First prototype: what must work

1. Open and edit two local repositories, including one with no devcontainer config. Switch between them without restarting the companion. Verify settings and extensions survive a companion recreation.
2. Open a bind-mounted checkout from a running devcontainer. Save a change in Editor and read it from the container terminal. Stop the container and verify local editing remains available. Verify a volume-only checkout does not resolve to an unrelated local directory.
3. Verify file ownership, paths with spaces, symlinks that cross the configured root, and overlapping mounts. Run this against disposable repositories and containers.
4. In the built custom server, verify sign-in, editor assets, WebSockets, dock switching, reload, the authenticated new-tab fallback, and loss of access after logout. Confirm there is no public companion listener and no Docker or secret mounts. Test this on supported localhost and private HTTPS setups before committing to the embed behavior.
5. Check required extensions in Open VSX with a real project. Use one representative C++ devcontainer to document which compiler paths, headers and debugger operations work from each environment.

## Follow-up, only if needed

Reuse DevHarbour's existing container terminal first. If operators need editor-triggered builds, prototype a scoped command bridge managed by DevHarbour. Resolve the target container, user, and work directory server-side, and expose only reviewed actions. Do not hand Docker access to code-server. Consider a project-specific language-server adapter only if a concrete extension supports it and the C++ spike shows it is needed. Neither approach provides general Dev Containers compatibility. Prefer the existing desktop workflow when full debugger or extension parity is required.

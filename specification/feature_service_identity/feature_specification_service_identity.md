# Service identity and launch

Tracked in [issue #81](https://github.com/axelthas/devharbour/issues/81).
The illustration is the design reference. The current UI opens a dialog from the Services menu.

![Three states of the Services menu: port 5000 not classified, the Configure service sheet, and SWIM Explorer under Open in DevHarbour](mockups/configure-service-menu.svg)

## Purpose and scope

An operator runs devcontainers, Compose sandboxes, and other containers that
publish ports. DevHarbour detects the ports, but it does not know which
application listens on each port. This feature lets the operator, or the
project, say what a port is: a web app with a name, an app type, and a start
path, or a port that is not web.

The feature applies to every Services menu and service chip on desktop and
mobile, and to the service viewer.

## Behavior

### Service identity

A service identity is the resolved description of one published container
port. It has these fields:

| Field      | Values                           | Purpose                                     |
| ---------- | -------------------------------- | ------------------------------------------- |
| `protocol` | `http`, `https`, `off`           | `off` means not web: copy address only      |
| `name`     | 1 to 40 characters               | Menu and viewer label                       |
| `app`      | an app type identifier, or `web` | Icon, tint and embed profile                |
| `path`     | starts with `/`, default `/`     | Path that DevHarbour opens after the origin |

An app type supplies the icon and tint. It does not authorize embedding. The
built-in app types are `web`, `map`, `api`, `docs`, `dashboard`, `opencode`,
`openchamber`, `novnc` and `supervisor`. An unknown `app` value must fall back
to `web` and must not fail the container listing.

### Resolution order

DevHarbour must resolve each published port from the first layer that
describes it:

1. **Operator override**, saved from the Services menu.
2. **Project declaration**, from the project files or container labels.
3. **Built-in default**, the current port table in `src/lib/portConfig.ts`.
4. **Not classified**: name `Port <N>`, no app type, no protocol.

The menu must show which layer applies: `yours`, `project` or `built-in`.
**Not classified** must replace the current "Not a web service" caption for
ports that no layer describes. "Not a web service" must appear only when a
layer sets `protocol: off`.

### Configure a port

1. The operator opens **Services** on a running container.
2. Every published TCP port has a **Configure service** action. Unknown TCP ports also offer **Copy address**.
3. The Configure sheet opens in the menu. It shows the identity key, for
   example `swim-explorer · 5000 -> 13000`, and the current values.
4. The operator selects a protocol, a name, an app type, a start path and a launch preference.
   The dialog hides web-only settings when the port is not a web service.
5. **Save** stores the override and refreshes container data. No container restart occurs.
6. **Reset to default** removes the override. The next layer then applies.

Save must reject an empty name and a path that does not start with `/`. A
failed save must keep the sheet open with the entered values and an error.

### Identity key

An override must apply to one service and one container port. The key is:

| Container type  | Key                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------- |
| Devcontainer    | Workspace and config labels, plus Compose identity when present.                                                      |
| Compose service | Project working directory, Compose project name, service name, and the managed instance volume identity when present. |
| Other container | Docker container name.                                                                                                |

All keys also include the TCP container port. They never include a container ID
or a published host port. Restarting a sandbox or rebuilding a devcontainer
keeps the override if its key is unchanged. A second Compose instance does not
inherit it, even when it uses the same project directory and port.

### Project declarations

Project files provide portable defaults. Local overrides take precedence and
never edit these files. Each declaration can set a name, protocol, app type,
start path and launch preference. The launch values are `viewer` (default) and
`direct`. A declaration cannot grant viewer access.

- Compose: use labels under the service, for example:

  ```yaml
  services:
    swim-explorer:
      labels:
        devcontainer-dashboard.service.5000.name: SWIM Explorer
        devcontainer-dashboard.service.5000.protocol: http
        devcontainer-dashboard.service.5000.app: map
  ```

  Managed Compose instances can also declare these fields under
  `x-devharbour.services.<service>.ports."<port>"`. DevHarbour emits the
  corresponding labels when it prepares the managed instance.

- Devcontainers: use `portsAttributes."<port>"` for `label` and `protocol`,
  or use `customizations.devcontainer-dashboard.ports."<port>"` for the full
  declaration. DevHarbour reads these fields from `devcontainer.metadata` when
  the Dev Containers tool emits them. These settings do not publish a port.
- Other containers can use the same Docker labels as Compose.

### Launch

**Prefer DevHarbour** is the default. DevHarbour offers the direct destination
as a secondary action when it can derive one. **Open directly in a new tab**
selects the app without the viewer. In Tailscale mode, the direct destination
can use the same validated, dedicated HTTPS origin as the viewer. If there is
no usable destination, DevHarbour reports that instead of opening another app.

Tailscale viewer access uses the existing port policy or explicit local
approval for the exact service. A global `off` still blocks that port. Live
Docker binding, authentication, and Tailscale rules still apply. The old
same-origin gateway keeps its existing policy and verified embed profiles.
Neither project metadata nor the launch preference grants authorization.

## Interfaces and constraints

- **Storage**: overrides persist in one JSON file in the DevHarbour data
  volume (`/data/service-overrides.json`), written by atomic rename. They survive DevHarbour recreation when it mounts the same volume. Source deployments can set `SERVICE_OVERRIDES_FILE` to a persistent writable path.
- **API**: `GET /api/services/identities` lists overrides.
  `PUT /api/services/identities` saves one override by container reference and TCP port. The server derives the key from live Docker metadata.
  `DELETE /api/services/identities` removes the corresponding override. All routes require an
  authenticated session.
- **Container data**: `ContainerData` gains a resolved identity per published
  port, computed once on the server. The initial load in
  [`src/routes/(desktop)/+layout.server.ts`](<../../src/routes/(desktop)/+layout.server.ts>) and
  [`/api/containers`](../../src/routes/api/containers/+server.ts) must return
  the same shape. Client components render the identity; they must not
  resolve it again.
- **Viewer**: [`src/lib/server/serviceViewer.ts`](../../src/lib/server/serviceViewer.ts)
  must re-check the identity and the route against live Docker state before it
  selects an iframe target. The client-provided label is display text only.
- **Compatibility**: the current port table remains the built-in layer.
  `SERVICE_PROXY_PORTS` keeps its meaning. Existing viewer URLs keep working.
- **Authorization**: every signed-in user is an operator and can save
  overrides. Brain MCP tools must not create, change or remove overrides.

## Out of scope

- Probing ports to guess the protocol or the application.
- Uploaded or remote icons. App types use built-in icons only.
- Publishing a port, or changing Docker port bindings.
- Per-user identities.

## Verification

- Configure port 5000 of a Compose service as `http`, name `SWIM Explorer`,
  app `map`. The entry moves to the web section with the map icon. No
  container restarts.
- Recreate the service with another host port. The identity remains.
- Start a second service that publishes container port 5000. It stays
  **Not classified**.
- Reset the override while a Compose declaration exists. The `project` layer
  applies.
- Declare a web port without a port policy entry. The declaration does not grant viewer access.
- Set `protocol: off`. The entry shows under "Not a web service" with copy
  only.
- Save each launch preference and verify that the primary launch opens the selected destination.
- Compare desktop and mobile Services for the same container: they show the
  same names and icons.

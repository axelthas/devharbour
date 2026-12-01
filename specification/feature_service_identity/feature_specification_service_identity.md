# Service identity and launch

**Proposed.** Tracked in [issue #81](https://github.com/axelthas/devharbour/issues/81).
Nothing in this specification is implemented yet.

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

An app type supplies the icon, the Nord tint, and the embed profile. The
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
2. For a not-classified port, the menu shows **Is this a web app? Configure…**.
   Every non-built-in entry also shows a **Configure service** button.
3. The Configure sheet opens in the menu. It shows the identity key, for
   example `swim-explorer · 5000 -> 13000`, and the current values.
4. The operator selects a protocol, a name, an app type and a start path.
   The sheet hides app type and path for `protocol: off`.
5. **Save** stores the override and updates the menu, the trigger icons and
   the mobile views on the next poll. No container restart occurs.
6. **Reset to default** removes the override. The next layer then applies.

Save must reject an empty name and a path that does not start with `/`. A
failed save must keep the sheet open with the entered values and an error.

### Identity key

An override must apply to one service and one container port. The key is:

| Container type  | Key                                                                     |
| --------------- | ----------------------------------------------------------------------- |
| Devcontainer    | `devcontainer.config_file` label, container port, transport             |
| Compose service | `com.docker.compose.project.working_dir`, service name, port, transport |
| Other container | container name, container port, transport                               |

The key must not contain a container ID or a published host port. Recreation
with a new host port therefore keeps the identity. Instances of one Compose
selection share the working directory and service, so they share an override.
Another service that publishes the same container port must keep its own
identity.

### Project declarations

DevHarbour must read these declarations, in this order, for the project layer:

1. Compose: `x-devharbour.services.<service>.ports."<port>"` with `name`,
   `protocol`, `app` and `path`.
2. Dev Containers: the standard `portsAttributes."<port>"` `label` and
   `protocol`, then `customizations.devcontainer-dashboard.ports."<port>"`
   for `app` and `path`. DevHarbour reads both from the
   `devcontainer.metadata` label, as it does for `remoteUser`.
3. Container labels: `devcontainer-dashboard.service.<port>.name`,
   `.protocol`, `.app` and `.path`.

The menu can show the current identity as a Compose or label snippet for the
operator to copy into the project.

### Launch

The launch label must follow the route that DevHarbour can actually use:

| Route                                                | Label                  | Result                                |
| ---------------------------------------------------- | ---------------------- | ------------------------------------- |
| Gateway or Tailscale allocation accepts the identity | **Open in DevHarbour** | Service viewer with the start path    |
| Only the published host port is reachable            | **Open in browser**    | New tab on `http(s)://host:port/path` |
| No route                                             | **No route**           | Disabled, with the missing condition  |

The gateway and Tailscale allocation must accept a port when the port policy
(`SERVICE_PROXY_PORTS`, `--gateway-ports`) allows it, or when an operator
override for that exact identity sets `http` or `https`. A project declaration
alone must not allow gateway or Tailscale exposure. For a declared web port
that the policy does not allow, the menu shows **Allow in DevHarbour**, which
opens the Configure sheet with the declared values.

## Interfaces and constraints

- **Storage**: overrides persist in one JSON file in the DevHarbour data
  volume, written by atomic rename. They survive DevHarbour recreation.
- **API**: `GET /api/services/identities` lists overrides.
  `PUT /api/services/identities` saves one override by key.
  `DELETE /api/services/identities` removes one by key. All routes require an
  authenticated session.
- **Container data**: `ContainerData` gains a resolved identity per published
  port, computed once on the server. The initial load in
  [`src/routes/+page.server.ts`](../../src/routes/+page.server.ts) and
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
- Declare a web port in the project without a port policy entry. The menu
  shows **Allow in DevHarbour** and the viewer does not embed it.
- Set `protocol: off`. The entry shows under "Not a web service" with copy
  only.
- Compare desktop and mobile Services for the same container: they show the
  same names and icons.

# Compose instances

Tracked in [issue #77](https://github.com/axelthas/devharbour/issues/77). The
original sandbox behavior is in
[Compose sandboxes](../feature_compose_sandbox/feature_specification_compose_sandbox.md).

## Purpose and scope

An operator runs more than one copy of one Compose system on one Docker host.
Each copy is an instance: a separate Compose project with its own subnets,
container names and published ports. The operator controls every instance from
the same Sandbox panel as the original sandbox.

DevHarbour also classifies each Compose system into a kind. The kind selects how
Docker Services presents the stack and can declare instance files and actions.
DevHarbour contains no values that belong to one solution, such as subnets, file
paths, modes or port numbers. A repository declares them.

## Behavior

### Terms

- **System**: one Compose selection of one repository: ordered files, optional
  environment file and profiles.
- **Original sandbox**: the system under its default project name. Its behavior
  is the behavior of Compose sandboxes.
- **Instance**: the system under a generated project name with a generated
  override file.
- **Slot**: an integer that identifies an instance in a pool.
- **Pool**: a slot range and a subnet template per network. The default
  template is `10.231.{slot}.0/24` and the default range is 1 to 254.
- **Address plan**: the map from source values to instance values for subnets,
  addresses, container names, published ports and fixed volume names.
- **Kind**: the classification of a system, for example `generic`, `web`,
  `database`, or a kind that a repository declares.
- **Presenter**: a built-in set of components that renders a stack of a kind.

### Select a target

- The Sandbox panel of a repository row keeps its files, version, check,
  services and actions.
- The panel shows a **Target** control. **Original sandbox** is the default and
  is always present. Each instance of the selection is also present, with its
  slot and state.
- Every panel action acts on the selected target.
- An instance that has no containers appears only in the Target control.
  Docker Services shows a project only when it has containers.

### Create an instance

1. The operator selects **New instance** in the Sandbox panel.
2. The server checks the selection with `docker compose config --format json`
   and checks the Compose version.
3. Under one exclusive lock, the server selects the first free slot in the pool
   and the kind's slot range, and reserves it.
4. The server writes the instance directory and checks the merged
   configuration. It does not create containers or networks.
5. The panel shows the planner warnings and selects the new instance as the
   target.

A slot is free when no Docker network subnet, no instance record, no
original-sandbox subnet and no reserved range overlaps its subnets. The server
fails closed when the pool is exhausted or when it cannot read Docker networks.
Only removal of the instance record releases a slot.

### Address plan

The server derives the plan from the resolved configuration. The browser only
displays the result.

- A managed bridge network with one explicit IPv4 subnet gets the subnet of
  its template for the slot. Source and destination prefix lengths must match.
  The gateway, IP range and auxiliary addresses move by the same offset. Each
  managed network must have a distinct destination subnet.
- A network without an explicit subnet needs no address change.
- A network with a fixed `name` gets the name `<instance>_<key>`.
- An external network stays shared, unless the kind marks it `perInstance`. The
  server refuses an instance when a shared external network has fixed service
  addresses.
- A fixed service address keeps its host part in the new subnet.
- In `extra_hosts`, only addresses of known static Compose service endpoints
  change. Unmapped addresses, IPv6 and `host-gateway` stay as declared.
- A fixed `container_name` becomes `<instance>-<service>`. The old name stays
  resolvable as a network alias on each instance network.
- An instance publication binds to `127.0.0.1` and Docker allocates the host
  port. The original sandbox ports do not change.
- Every non-external named volume uses a random instance identity, separate
  from the slot and project name: `devharbour_<identity>_<key>`. Reusing a slot
  does not attach a retained volume. External volumes stay shared.
- The server does not rewrite environment values. The plan lists only the names
  of variables whose value contains a source address.
- The server refuses an instance that needs an IPv6 subnet change.
- Compose interpolation receives `DEVHARBOUR_INSTANCE` and `DEVHARBOUR_SLOT` for
  instance calls, so that a repository can parameterize itself.

### Run an instance

- Instance calls add `--project-name <instance>` and give the override file as
  the last `--file`. The original sandbox calls do not change.
- Instances share the images of the host. **Start** does not pull.
- Before an action, the server checks the source, the kind and the instance
  policy again. When one of them changed since the plan, the server refuses the
  action and the panel offers **Review plan**. Review plan keeps the slot and
  the volume identity.
- The server refuses an action when a container of the instance project does
  not carry the instance label and the volume identity of that record.

### Run a kind action

- A kind can declare a choice action, for example a mode, with options, target
  services, an argument template and an optional read-back command.
- The browser sends only the selection, the target, the action identifier and
  the option.
- The server validates the option, substitutes it as one argument and runs the
  command in each target service with `docker compose exec -T` as one tracked
  run. It then runs the read-back command.
- The server stores the value, the time and the result (`ok`, `partial` or
  `failed`) per project in process memory. A restart clears it. A failed run
  does not store a new value.
- An option that the kind marks for confirmation requires a confirmation.

### Remove an instance

- Removal uses the reviewed preview and token of Compose sandboxes. The preview
  also lists the instance directory.
- Removal removes the containers, the networks of the instance and the instance
  directory. It keeps volumes, images and source files. No action runs
  `docker compose down`.
- **Remove instance** in the Sandbox panel also discards a prepared instance
  that has no containers, with the same preview.
- A partial removal keeps the record and the slot.
- Removal reads only the instance record. When the source workspace is deleted,
  Docker Services can still stop the instance containers and remove the
  instance.

### Classify a system

The first source that answers decides the kind:

1. A top-level `x-devharbour` block in the resolved configuration.
2. An operator profile in DevHarbour data, matched by canonical repository path
   and ordered files, for a repository that the operator cannot change.
3. An allowlisted built-in kind label (`generic`, `web` or `database`) when all
   running containers of the owned project agree. This is display-only.
4. Built-in heuristics: `web` for published HTTP ports, `database` for official
   database images without HTTP ports. Heuristic kinds are display-only.
5. `generic`.

The server validates each kind descriptor and refuses unknown keys, interpolated
values, oversize values and paths that escape the repository. An invalid
declaration does not fall through to a later source. Inspection shows a warning
and uses `generic`, and the server refuses new instances. The original sandbox
is not blocked. Label and heuristic kinds do not enable instance files or
actions. Compose drops service-level extension fields from `config` output, so
per-service values must be in the top-level block.

A descriptor has `schema: 1` and can declare:

- `kind`, `title` and `presenter`.
- `services`: a role (`app` or `support`) and endpoints (port, label,
  protocol) per service.
- `defaults.services`: the services that the panel selects by default.
- `instances`: the slot range, network templates and `perInstance` flags, the
  port policy (`loopback-ephemeral`) and instance files.
- `actions`: choice actions.
- `panels`: `endpoints`, `addresses`, `urls` or `choice:<action>`.

Example, with placeholder values:

```yaml
x-devharbour:
  schema: 1
  kind: example-stack
  presenter: profile
  services:
    web: { role: app, endpoints: [{ port: 8080, label: UI, protocol: http }] }
  defaults: { services: [web] }
  panels: [addresses, 'choice:mode']
  instances:
    networks:
      backend: { subnet: '10.231.{slot}.0/24' }
    files:
      - id: hosts
        from: { path: config/hosts }
        rewrite: addresses
        mount: { role: app, target: /etc/example/hosts }
  actions:
    mode:
      type: choice
      label: Mode
      options: [primary, standby]
      confirm: [standby]
      services: [web]
      argv: [example-mode, '{option}']
      readBack: [example-mode, --show]
```

DevHarbour does not mount or edit `/etc/hosts` by default. Docker continues to
create it. An `instances.files` declaration applies only to the selected
services and is independent of the stack kind or presenter:

- For a service with a custom, static hosts file, set `mount.target` to
  `/etc/hosts`. The replacement must include all entries the service needs.
  Use this only if the service does not write to `/etc/hosts`.
- For a service that writes `/etc/hosts` at startup or during a mode change,
  declare each input template and use the path the service reads as the mount
  target. Leave the live `/etc/hosts` writable. Different solutions can declare
  different paths, services, and templates.

Each source is a repository-relative text file. `rewrite: addresses` (the
default) replaces only known static Compose service IPv4 addresses.
`rewrite: subnet-addresses` explicitly enables subnet-wide rewriting by host
offset. Use it only if all addresses in the remapped subnet belong to the
instance. Other addresses are unchanged. The server writes the copy under
its instance directory and mounts it read-only. It does not edit the source
file or run repository scripts.

### Present a stack

- Docker Services renders each Compose project through the presenter of its
  kind. A shared shell renders the header (name, version, kind and slot chips,
  running count) and the group actions. A presenter adds header actions, panels
  in the expanded group and an addition to each container row.
- Built-in presenters are `generic`, `web`, `database` and `profile`. `web` and
  `database` add endpoint chips. `profile` composes built-in parts from the
  descriptor: choice actions, endpoints and an addresses panel. A repository
  configures a presenter. It never supplies code.
- An unknown presenter falls back to `generic`. `generic` adds nothing, so the
  group matches the original Compose group.
- An instance project opens the instance removal preview from its group.

## Interfaces and constraints

- The instance root is `<WORKSPACE_ROOT>/.devharbour/instances/`. Each instance
  directory contains `instance.json`, `override.yaml` and `files/`. The root is
  inside the workspace mount, so bind mounts of rendered files resolve on the
  host. Workspace discovery skips `<WORKSPACE_ROOT>/.devharbour/`.
- Operator profiles are JSON descriptors in
  `/data/compose-kind-profiles/<key>.json`. The key is the SHA-256 of the JSON
  array of the canonical repository path and the ordered files. DevHarbour has
  no editor for profiles.
- The pool comes from the DevHarbour server environment.
  `DEVHARBOUR_INSTANCE_POOL` replaces the default subnet template.
  `DEVHARBOUR_INSTANCE_RESERVED` lists CIDR ranges, separated by commas or
  spaces, that no slot can use.
- The server validates every source, file and instance path below the workspace
  root, including symlinks.
- The override file contains no environment values. The server writes instance
  files by atomic rename.
- Instance containers carry the `devcontainer-dashboard.instance`,
  `devcontainer-dashboard.slot` and `devcontainer-dashboard.volume-identity`
  labels. A declared kind adds `devcontainer-dashboard.kind` and
  `devcontainer-dashboard.presenter`.
- The override uses the Compose `!override` tag. The server refuses instances
  below Compose 2.24.4 with a clear message. The original sandbox has no new
  version requirement.
- Run conflicts are per project. Instance runs lock the instance project, not
  the shared source directory. Original sandbox runs keep their current locks.
- Responses contain no environment values, build arguments, secrets or labels
  outside the DevHarbour labels. Compose child processes do not inherit
  DevHarbour credentials.
- API: [instances](../../src/routes/api/compose/instances/) (list, create,
  review plan), [instance removal](../../src/routes/api/compose/instances/remove/)
  (preview, remove), [kind action](../../src/routes/api/compose/action/),
  [stack view](../../src/routes/api/compose/stack/) and the instance target of
  the [run API](../../src/routes/api/compose/run/).
- Source: [descriptor validation](../../src/lib/server/kindDescriptor.ts),
  [kind resolution](../../src/lib/server/composeKinds.ts),
  [planner](../../src/lib/server/composeInstancePlan.ts),
  [store and allocator](../../src/lib/server/composeInstances.ts),
  [orchestration](../../src/lib/server/composeInstanceService.ts),
  [removal](../../src/lib/server/composeInstanceRemoval.ts),
  [command contract](../../src/lib/composeCommands.ts) and
  [presenters](../../src/lib/components/stack/).

## Out of scope

- Selection of a slot by the operator and an address plan preview before
  **Create**.
- IPv6 subnet changes, non-bridge managed networks and more than one explicit
  IPAM subnet per managed network.
- Host route and VPN range detection. Use `DEVHARBOUR_INSTANCE_RESERVED`.
- Pool configuration in Settings.
- Persistence of kind action results across restarts.
- Volume removal.
- Presenter code from repositories.
- File extraction from images.
- Exposure of instances through the Brain MCP endpoint.

## Verification

Use a disposable Docker host and a fixture without solution content: two
networks with fixed subnets, fixed addresses, `extra_hosts`, a fixed
`container_name`, a published port, a fixed volume name and an instance file.
The Compose tests in
[compose-sandbox.test.mjs](../../scripts/tests/compose-sandbox.test.mjs) cover
the descriptor, planner, allocator, commands, runs, removal and actions with a
fake Docker client. They do not establish real-Docker acceptance.

- Open the panel. Check that the original sandbox behaves as in Compose
  sandboxes.
- Create two instances in parallel. Check different slots and no overlap.
- Check the override. Check that no environment value appears in a response or
  in the override.
- Start the original sandbox and both instances. Check that no address, name or
  port collides and that the old container name resolves.
- Run a choice action with one failing service. Check the `partial` result.
- Change the source Compose file. Check that Start is refused until Review plan.
- Remove an instance. Check that volumes stay and the slot is free. Force a
  failed container removal and check that the record and the slot stay.
- Use a Compose version below 2.24.4. Check the refusal message.

## Observe the current choice

Tracked in [issue #77](https://github.com/axelthas/devharbour/issues/77).
An observation reports the value configured on the sandbox hosts now. It does
not report the last choice requested in DevHarbour or prove that a process has
applied the configured value. A choice action and its existing `readBack`
command remain unchanged.

### Declaration

A schema 1 choice action can opt in with `x-devharbour.actions.<id>.observe`.
For example, add the following to an action whose option IDs are `primary` and
`standby`:

```yaml
observe:
  type: container-property
  path: /etc/example/service-mode
  key: example.system.mode
  values:
    primary: primary
    standby: standby
```

- `type` selects a built-in reader. `container-property` is the only initial
  reader. The declaration cannot supply a command or a parser.
- `path` is a literal absolute path inside the target container. `key` is the
  literal property name. The reader accepts one matching `key=value` entry,
  trims surrounding whitespace and compares the value exactly. A missing or
  duplicate entry, or an unmapped value, is not a valid observation.
- `values` is a nonempty map from file values to declared option IDs. The UI
  uses the existing choice labels for those IDs. The server rejects unknown
  fields, invalid or oversized values, interpolation and invalid paths.
- The reader uses the choice action's service selector against the resolved
  selection. Descriptors without `observe` keep their existing behavior.

### Read interface and ownership

- The Sandbox panel and Docker Services use one authenticated, read-only,
  non-cacheable endpoint: `GET /api/compose/observation`. The request
  supplies `repoPath`, ordered `file` values, optional `profile`, `envFile`
  and `tag`, the expected `project`, optional `instance`, and the `action` ID. It does not
  accept a path, key, command, or container ID from the browser.
- The server resolves the validated literal declaration. For the original
  sandbox, it checks the Compose project and working-directory ownership. For
  an instance, it checks the selection, instance project, and volume identity
  against the instance record. If the source or ownership cannot be verified,
  the server must not read any container. A matching project name is not enough.
- The server reads each matching running container separately by Docker ID,
  including replicas. It applies a size limit, a deadline, and a concurrency
  limit. It must not start containers, write overrides, or change files.
- The response identifies the target and action, gives the time of observation,
  and reports the aggregate and per-host results. A host result identifies the
  service and container when known and reports one of `observed`, `stopped`,
  `missing`, `unreadable`, or `invalid`. Only `observed` carries a mapped option
  ID. The response never includes the path, file contents, raw values, or
  Docker diagnostics.

### Display and refresh

- The choice options form one segmented switch. A fully verified observation
  highlights its option: every expected host reports the same valid value.
  Stopped containers and selected services with no container count as
  expected hosts.
- If valid values agree but coverage is incomplete, the option stays
  highlighted with a warning dot, and a chip shows the verified count, for
  example `16/17 hosts`. If valid values disagree, no option is highlighted.
  Each reported option is outlined with its host count, and a `Mixed` chip
  appears. If no valid value is available, an `Unknown` chip appears. A chip
  opens the per-host results.
- The switch shows no printed status text for an observable choice. A failed
  or partial request appears as a chip. It never moves the highlight. A failed
  observation must not break the rest of the stack view.
- Hosts can apply an accepted request after it returns. After a request that
  did not fail, the switch reads again with growing pauses of at most
  3 seconds, for at most 45 seconds, until every observed host reports the
  requested option. Meanwhile, the requested option shows a spinner and an
  outline, and an `Applying` chip shows how many hosts report it. No `Mixed`
  warning appears during this time. If the time ends first, the switch shows
  the observed state.
- Read on view open or target change, after a choice request completes, and on
  the switch refresh button. Do not add reads to the general container poll or
  instance list. A refresh keeps the current highlight until it answers.
  Discard a late response for a previous selection or target.
- Docker Services finds the source of an original sandbox from an active run
  or from the Compose labels of its containers: working directory, ordered
  files, environment file and version tag. DevHarbour version overrides are
  not source files. Compose does not record profiles, so recovery uses none.
  The recovered selection must resolve to the same project, include every
  service of the project and own every container. Otherwise Docker Services
  presents the stack as `generic` and does not observe it. Do not infer a
  source from the project name.

### Verification for observations

- Run an original sandbox and an instance with different file values. Verify
  that each view reports only the selected project.
- Change the file through the sandbox's normal mode control outside DevHarbour.
  Verify that refresh shows the new value without changing **Last request**.
- Give two replicas different values. Verify `Mixed` and per-host results.
- Stop a host, remove a selected service's container, or make the property file
  invalid. Verify incomplete coverage and `Unknown` when nothing is valid.
- Supply a foreign same-name project or a mismatched instance identity. Verify
  that DevHarbour reads no files. Switch targets while a read is pending and
  verify that the old response is discarded.

## Run setups

A repository can declare named run setups. The active setup defines which
services a complete run contains. Results count against that setup, not
against every declared service.

### Setup declaration

```yaml
x-devharbour:
  setups:
    default: full
    options:
      full: { label: Full, services: all }
      no-redundancy: { label: No redundancy, exclude: [sdp-b, cdr-b] }
      minimal: { label: Minimal, services: [sdp-a, cdr-a, atm1] }
```

- Each option has a label and one service rule: `services: all` (the default),
  a `services` list, or an `exclude` list. A setup cannot have both lists.
- `default` names an option. Without `default`, the first option applies.
- At most 16 options. Unknown keys and invalid IDs refuse the descriptor.
- DevHarbour drops names that the selected files and profiles do not define,
  and adds the transitive `depends_on` services of the setup.

### Active setup

1. A setup that Start used is selected. DevHarbour stores the choice per
   project in the data volume. Start with a custom service list clears it.
2. Without a stored choice, DevHarbour infers the setup whose services equal
   the running services exactly. A stopped setup service never makes the run
   match a smaller setup.
3. Otherwise the default setup applies.

### Counting

| Service                   | Gets the action | Result  |
| ------------------------- | --------------- | ------- |
| In setup, running         | yes             | counts  |
| Running outside the setup | yes             | counts  |
| In setup, not running     | no Compose call | fails   |
| Outside, not running      | no              | skipped |

The same rule selects the hosts that a choice observation expects. Docker
Services shows `running/in setup`, the setup label with its source, and the
number of services that run outside the setup. A stopped service outside the
setup shows a dashed chip instead of an error.

### Start a setup

- The Sandbox panel shows the declared setups above the services. A setup
  selects its services. A selection that equals no setup is `Custom`.
- Build, Start, and Pull send the setup ID. The server resolves the services
  again and refuses an unknown setup.
- After a successful Start, DevHarbour stops the running services outside the
  setup in a follow-up Stop run.

### Verification for setups

- Parse valid and invalid declarations, and resolve dependencies in order.
- Infer an exact match, use the default for a partial run, and prefer a stored
  choice.
- Run a choice with a stopped service outside the setup. Verify success and a
  skipped entry. Select a setup that contains the service, and verify failure
  without a Compose call.
- Start a setup while an extra service runs. Verify the Start services, the
  follow-up Stop, and the stored choice.

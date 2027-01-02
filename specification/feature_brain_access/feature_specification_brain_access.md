# Brain shell access (MCP)

The dashboard can give an MCP client, ClickUp Brain, shell access to individual containers. One MCP endpoint serves all containers. The operator grants access to one container at a time in the dashboard. Brain can use only the containers that the operator granted.

## Trust model

- A grant gives arbitrary commands as the container user. It also gives everything that the container reaches: mounts, credentials, networks and sockets.
- A container with the Docker socket mounted can control every container on the host. The grant dialog marks this as a danger. The operator must accept it explicitly.
- Brain cannot create, extend or widen grants. The MCP endpoint has no tools for grants, Docker, networks or the host. Brain can ask for more time with `request_more_time`; only the operator extends a grant. Exception: when the operator turns on [Autogrant](#autogrant), AI agents grant themselves access.
- The MCP endpoint has its own listener and its own bearer token. Publishing it does not publish the dashboard UI, its cookies or its other routes.
- The dashboard password does not give MCP access, and the MCP token does not give dashboard access.

## Architecture

```text
ClickUp Brain
  -> HTTPS (Tailscale Funnel or another reverse proxy)
  -> host loopback, BRAIN_MCP_PORT
  -> dashboard process, dedicated MCP listener (POST /mcp, bearer token)
  -> grant check against live Docker state
  -> Docker exec API in the granted container, one PTY per command or persistent shell

Operator browser
  -> dashboard listener, GET /api/brain/terminal (WebSocket, session cookie, same origin)
  -> live output of one command or shell; keystrokes only after "Take over"
```

| Module                                        | Purpose                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| `src/lib/server/brain/gateway.ts`             | Configuration, listener, bearer authentication and request limits      |
| `src/lib/server/brain/mcp.ts`                 | JSON-RPC: `initialize`, `ping`, `tools/list`, `tools/call`             |
| `src/lib/server/brain/tools.ts`               | The seven tools, argument validation and the audit log entries         |
| `src/lib/server/brain/access.ts`              | Grant lifecycle, expiry, revocation and container-run checks           |
| `src/lib/server/brain/autogrant.ts`           | Autogrant: available targets, self-grants, extension                   |
| `src/lib/server/brain/autograntConfig.ts`     | Reads the `brain-autogrant` setting                                    |
| `src/lib/server/brain/browserGrant.ts`        | Opens a browser grant for the operator route and Autogrant             |
| `src/lib/server/brain/executions.ts`          | Docker exec runtime, output retention, stdin and verified cancellation |
| `src/lib/server/brain/shells.ts`              | Persistent shells: start script, prompt markers, typed commands        |
| `src/lib/server/brain/viewers.ts`             | Terminal viewer protocol: replay, live output, operator input          |
| `src/lib/server/brainTerminal.ts`             | WebSocket transport for terminal tabs, on the dashboard listener       |
| `src/lib/server/brain/exposure.ts`            | Reach analysis for the grant dialog                                    |
| `src/lib/server/brain/targets.ts`             | Live target inspection for SvelteKit routes (user, directory, reach)   |
| `src/lib/server/brain/state.ts`               | Process-wide state on `globalThis`, shared by both server bundles      |
| `src/lib/brainAccess.svelte.ts`               | Browser state, provided as context by the dashboard page               |
| `src/lib/components/BrainAccessButton.svelte` | Grant control on devcontainer rows, cards and service rows             |
| `src/lib/brainActivity.ts`                    | Group retained commands and calls by container                         |
| `src/lib/brainAlerts.ts`                      | Ending-grant and time-request rules for warnings and notifications     |
| `src/lib/components/BrainPane.svelte`         | Desktop split pane: endpoint, grants and Brain activity                |
| `src/lib/components/BrainActivity.svelte`     | Container groups and their command timelines in the desktop pane       |
| `src/routes/mobile/brain/+page.svelte`        | Mobile Brain tab: native grouped list of commands, newest first        |
| `src/routes/mobile/brain/[id]/+page.svelte`   | Mobile command screen: goal, command, output, Open in terminal         |
| `src/lib/components/BrainTerminalTab.svelte`  | Terminal view of one command or shell, with Take over and Stop         |
| `src/lib/components/TerminalManager.svelte`   | Drawer: one Brain tab per container, with a list of its shells         |

The modules that the custom server imports use relative imports only, because `tsconfig.server.json` compiles them without SvelteKit aliases. `targets.ts` and `http.ts` are SvelteKit-only.

## Configuration

Use launcher flags instead of creating an environment file:

```bash
# Local MCP, published only on host loopback.
bash scripts/run-dashboard.sh --build --brain

# Public MCP through the existing mounted Tailscale socket.
bash scripts/run-dashboard.sh --build \
  --tailscale-socket /var/run/tailscale/tailscaled.sock \
  --origin https://YOUR-NODE.YOUR-TAILNET.ts.net \
  --brain-funnel
```

`--brain-funnel` implies `--brain`. It exposes only the dedicated bearer-protected MCP
listener, never the dashboard or the authenticated service gateway. It does not grant
access to any container. The operator must still use **Grant Brain**.

| Launcher flag             | Purpose                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `--brain`                 | Enable MCP. Create or reuse a private 64-character token in `/data/brain-mcp-token`.       |
| `--brain-token-file PATH` | Enable MCP with an existing Docker-host file, mounted read-only at `/run/brain-mcp-token`. |
| `--brain-port N`          | Local MCP port, default `3100`. Implies `--brain`.                                         |
| `--brain-funnel`          | Explicit public opt-in through LocalAPI. Requires the Tailscale socket and HTTPS origin.   |
| `--brain-funnel-port N`   | Public HTTPS port, default `10000`. Requires `--brain-funnel`.                             |

The public port must be `443`, `8443` or `10000`. It must not overlap the dashboard,
MCP, AI, gateway, or service allocation ports. The default `10000` is outside the
default service range `8400-8499`. Existing daemon entries on the requested port are
refused, including foreground, service, and disabled Funnel reservations.

In bridge mode the launcher publishes MCP as `127.0.0.1:<port>:<port>`, even when
the dashboard uses a wildcard bind. In Tailscale mode it uses host networking and the
MCP listener binds directly to host loopback. No separate CLI Funnel command is needed.

Tailscale must already have MagicDNS, HTTPS, and Funnel permission for this node.
The dashboard does not change tailnet policy or claim external reachability from a
successful LocalAPI write. A daemon/API or port-conflict failure prevents readiness.

Retrieve the generated token explicitly:

```bash
docker exec <dashboard-container> cat /data/brain-mcp-token
```

Use the URL from the Brain panel (also printed in startup logs) in the ClickUp MCP
connection. Set `Authorization: Bearer <token>`. The token is not returned by the
dashboard API or printed in logs. A supplied token file must be readable by the
container operator. Do not commit a token file.

The generated token persists in the dashboard data volume. A container restart reuses
it. Each new `--build` instance has a separate data volume, so a new build instance
gets a new token unless a stable `--brain-token-file` is supplied.

Without startup configuration the header shows **Brain disabled** with launch instructions.
The following environment variables remain available for direct deployments:

| Variable                | Default | Purpose                                                                    |
| ----------------------- | ------- | -------------------------------------------------------------------------- |
| `BRAIN_MCP_TOKEN`       | (empty) | Bearer token, 32 to 512 characters without whitespace                      |
| `BRAIN_MCP_TOKEN_FILE`  | (empty) | Absolute path of a file that contains the token. Use one of the two.       |
| `BRAIN_MCP_PORT`        | `3100`  | Listener port                                                              |
| `BRAIN_MCP_PUBLIC_URL`  | (empty) | HTTPS URL that the panel shows, for example the Funnel URL                 |
| `BRAIN_MCP_ENABLED`     | `0`     | `1` creates/reuses the automatic token when no explicit credential is set. |
| `BRAIN_MCP_FUNNEL`      | `0`     | `1` opts into public Funnel setup through the mounted socket.              |
| `BRAIN_MCP_FUNNEL_PORT` | `10000` | Public port for automatic Funnel setup.                                    |

The server reads the token at startup and removes `BRAIN_MCP_TOKEN` from its environment, so terminals and other child processes do not inherit it. A token in `--env-file` is still visible in `docker inspect` of the dashboard container. A token file keeps it out of the container configuration.

Explicit Brain launcher flags override legacy Brain settings from `--env-file`, including
the inline token and public URL. Other environment-file values are unchanged.

### Funnel ownership and cleanup

`src/lib/server/brain/startup.ts` reuses the ETag-protected Serve configuration client.
It adds the MCP TCP/Web pair and `AllowFunnel` entry only. It never resets Serve config.
A private journal at `/data/brain-funnel.json` records intent before the daemon write.
A process lock prevents concurrent use of the same journal.

Graceful shutdown removes only an exact owned TCP/Web/Funnel triple. Operator edits
transfer ownership and are preserved. The next start recovers a retained intent,
including when Funnel is now disabled, provided the same data volume and Tailscale
socket are retained. A hard kill or power loss can leave the route until this recovery;
the bearer-protected upstream is unavailable while the dashboard is stopped. Do not
reuse its local port for an unrelated unauthenticated service while a stale route remains.
Corrupt journals or uncertain locks require manual inspection rather than unsafe cleanup.

`npm run test:brain` includes launcher argument, token persistence, ownership, conflict,
restart recovery, ETag retry, and lost-response cleanup regressions. They use fake
Docker boundaries and a disposable Unix LocalAPI fixture, not a real public Funnel.

## Grants

1. The operator selects **Grant Brain** on a running container.
2. The dashboard inspects the container and shows the user, the start directory and the reach.
3. The operator selects a duration: 15 minutes, 1 hour or 4 hours.
4. When the reach contains a danger, the operator accepts it explicitly.
5. The server inspects the container again. It refuses the grant when `State.StartedAt` differs from the reviewed value.

The user is the devcontainer remote user, else the image user, else root. This is the same user as the **Open with** terminal. The start directory is the container workspace folder, else the image working directory.

A grant ends when:

- it expires,
- the operator revokes it (one grant or all grants),
- the container stops, restarts, is rebuilt or is removed. Every MCP call and every dashboard status poll compares the container ID and `State.StartedAt` with the grant.

When a grant ends, its running commands receive TERM, then KILL. Brain also loses access to the output of its earlier commands. The operator can still read retained output in the panel.

## Grant extension

The operator can extend a live grant, so a long build or test run does not stop at the end of the grant.

1. The operator selects **Extend** on the grant and selects 15 minutes, 1 hour or 4 hours. On a phone, **Extend access** opens a sheet with the same durations.
2. The dashboard sends `PATCH /api/brain/grants/[id]` with `{ "minutes": 15 | 60 | 240 }`.
3. The server checks the grant against live Docker state, as for every MCP call. It refuses an ended grant (404) and a container that stopped, restarted or was removed (410).
4. The server adds the minutes to the current end of the grant. There is no upper limit. The user, the start directory and the reach do not change, so the grant needs no new review.
5. The audit log records `extend` with the duration and the new end. The Brain activity view shows it in the timeline of the container.

Five minutes before a grant ends (`BRAIN_GRANT_WARNING_MINUTES`), the dashboard warns the operator:

- The container group shows a live countdown, the number of running commands that stop, and quick +15 min and +1 hour buttons. The time bar and the container chip turn amber, and the pane header shows `N ending soon`.
- On a phone, the live strip above the tab bar shows the countdown. A tap opens the **Extend access** sheet.
- A browser notification fires once per end time. An extension sets a new end time, so the warning can fire again before the new end.

### Brain's time request

Brain calls `request_more_time` with `target_id`, `minutes` (15, 60 or 240) and a `reason` of at most 200 characters. The request grants nothing:

- The server stores one request per grant. A new request replaces the previous one.
- The container group shows the request with **Extend by**, **Other duration** and **Dismiss**. A browser notification fires once per request.
- An extension clears the request. **Dismiss** (`DELETE /api/brain/grants/[id]/time-request`) marks it `dismissed` and records `dismiss_time_request`.
- `list_targets` returns `seconds_left` and `time_request` with `status` `pending` or `dismissed`. After an extension, `time_request` is absent and `expires_at` is later.
- `execute`, `read_output` and `open_shell` results include `grant_expires_at` and `grant_seconds_left`, so Brain notices an extension or a near end without another `list_targets` call.

### Browser notifications

The browser asks for permission only after an operator action: **Grant Brain**, **Extend**, or **Notify me** in the Brain pane header. The header shows **On** or **Blocked** after the decision. Notifications need a secure context (HTTPS or `localhost`). Without the Notification API, the button does not show and the dashboard warnings remain. A click on a notification focuses the dashboard and the container group. Notification state is per page session: a reload can show a warning again.

## Tools

| Tool                | Purpose                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `list_targets`      | List granted containers with name, kind, Compose service, workspace, user and expiry      |
| `open_shell`        | Start a persistent shell in one target and wait for its first prompt                      |
| `execute`           | Run a command in a shell, or start one process. Wait up to `wait_seconds` (20, ≤60).      |
| `read_output`       | Read output from an absolute cursor, optionally after waiting for new output              |
| `write_stdin`       | Write to an interactive command, optionally followed by end-of-file                       |
| `cancel_execution`  | Stop a command or close a shell, and report whether the stop was confirmed                |
| `request_more_time` | Ask the operator to extend a grant, with minutes and a reason. Changes nothing itself     |
| `acquire_access`    | With Autogrant on, grant yourself access to a running container or the DevHarbour browser |
| `release_access`    | End a grant when the task is done                                                         |

`list_targets` also lists the open shells of each target: `shell_id`, name, `ready`, `busy`, controller and working directory. It also returns `seconds_left` and, after a `request_more_time` call, `time_request`.

Every `execute` call requires a non-blank `goal` of at most 200 characters. The goal describes what the command should accomplish. The command is refused if its goal is missing or invalid. This changes the MCP tool contract: clients must refresh their tool schemas and supply `goal` before upgrading.

An `execute` call can also supply an `intent` of at most 200 characters. It describes the broader task for that grant and appears as **Working on**. An accepted command replaces the grant's previous intent; an empty string clears it. An omitted intent leaves it unchanged. Failed or refused calls do not update it. `list_targets` returns the current intent when one is set. The intent is process-local and ends with its grant; it is not a verified task state.

Without `shell_id`, every `execute` call starts a new process with `bash -lc`, or `sh -lc` when bash is missing, in its own pseudo-terminal (PTY, 120 x 32). The working directory and variables do not carry over between calls. stdin is `/dev/null` unless `interactive` is true. Commands run with `TERM=dumb`, `NO_COLOR=1`, `PAGER=cat`, `GIT_PAGER=cat` and `GIT_TERMINAL_PROMPT=0`.

The PTY merges stdout and stderr, and its CRLF line endings are converted back to LF, so Brain reads output as without a terminal. For an interactive command, the PTY echoes input into the output. `close_stdin` sends Ctrl+D (end-of-file in canonical terminal mode); after that, Brain cannot write to the command again.

### Work sessions and tool goals

Start each chat or task with `set_session({ agent, session_name?, goal })`. Use
its returned `work_id` on subsequent calls. Do not use the displayed chat name
as a key. Two chats can have the same name or share one transport connection.
Call `set_session` again with the same `work_id` to change the overall goal.
Older tool calls retain the goal that was current when they started.

Tools that change state require `work_id` and a short, nonblank call `goal`.
Read-only tools accept both fields but normally do not require them. A read without a work
ID appears as unattributed. `brimi_read` requires the originating work ID. Older clients must refresh their tool definitions
and start a work session before using an acting tool. The work ID does not prove agent identity or change any container grant or terminal takeover rule. Remote Brimi uses it to scope access to chats created by that work. Do not include secrets in names or
goals. Work sessions are bounded and process-local. Start a new one after a
server restart or when the server no longer recognizes its ID.

### Native Brimi chats from an external AI

The authenticated external MCP listener can create a native Brimi chat without
opening the browser or a terminal. The local MCP listener used by Brimi does not
expose these operations. The chat appears in Brimi history and its link requires
normal dashboard sign-in. The response uses the configured dashboard `ORIGIN`
when available and otherwise returns a relative dashboard link.

| Tool           | Purpose                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brimi_create` | Create an idle chat by title. Return the session ID and dashboard link.                                                                                                                                     |
| `brimi_send`   | Queue text in the chat and return the message ID.                                                                                                                                                           |
| `brimi_read`   | Return busy state, inbox count and the latest ten messages, newest first. Use the returned cursor for older messages. Only visible user and assistant text is returned, up to 3,500 characters per message. |
| `brimi_stop`   | Request an interrupt. The chat and transcript remain visible.                                                                                                                                               |

All four use the same `work_id`. Create and send also require a client-generated
`request_id`. Reuse that ID with identical input after uncertain delivery, not
for new content. A request with an uncertain result is not replayed automatically.
The external handle lasts up to four hours and does not survive a dashboard
restart. Chats remain in normal Brimi history. Each work session can create up to
eight remote chats; each chat accepts up to 64 remote messages.

These chats are text-only. The caller's container and browser grants do not
carry over. Neither the caller nor the chat can grant tools or attach to a
pre-existing Brimi chat. The operator can open the conversation, send messages,
stop it or archive it in Brimi. Archive prevents further remote interaction.
Start a separate native chat to use tools. Goals and operation outcomes appear
in Brain activity; message content stays in the Brimi transcript.

## Autogrant

Autogrant is one global setting, `brain-autogrant` in **Settings > AI and MCP**. It is off by default. Manual grants work the same with Autogrant on or off.

With Autogrant on:

- `list_targets` returns `autogrant: true` and `available`: every running container that DevHarbour can grant, and the DevHarbour browser (`id: browser`) when no browser grant exists.
- `acquire_access` with `target` (a container name, an ID prefix of at least 12 characters, or `browser`) and `minutes` (15, 60 or 240, default 60) opens a grant. A container grant uses the same inspection, user and start directory as a manual grant, also for containers with host reach. The browser grant allows clicks and typing, like a manual browser grant with input.
- When a live grant to the target exists, `acquire_access` returns it.
- `request_more_time` on an automatic grant extends it at once (status `extended`). On a manual grant it still sends a request to the operator.
- `release_access` ends a grant.

Rules:

- Autogrant never covers the DevHarbour container itself. An agent cannot change its own access controls through a shell.
- Only the operator turns Autogrant on. The Brain browser cannot change `brain-autogrant` or set `BRAIN_AUTOGRANT` through Settings (403). The Brain browser still cannot use `/api/brain/`.
- An automatic grant ends like any grant: at expiry, on revocation, and when its container stops, restarts or is rebuilt.
- Turning Autogrant off ends every automatic grant at the next status poll or MCP call.
- Every automatic grant is marked `automatic` and recorded as `auto_grant` and `auto_extend` in the audit log.
- `acquire_access` results tell the agent to work only inside the target and not to act on the host or other containers through its sockets, mounts or credentials. That is an instruction, not isolation.

Visibility: while Autogrant is on, a banner shows on the desktop home and on every phone tab except Brain. It cannot be dismissed. It lists every automatic grant with its user, current task and time left, and offers **Manage**, **Settings** and **Revoke automatic grants**. Container rows show **Brain auto**.

The setting is read from the managed configuration on every check, so a change applies at once. `BRAIN_AUTOGRANT=1` turns it on for a direct deployment without a managed configuration.

## Persistent shells

A one-off command runs in its own process and does not carry state between calls. A persistent shell is a long-lived interactive shell that Brain types commands into, so the working directory and variables carry over. The operator can open its terminal on request.

1. `open_shell` selects the first available interactive shell: zsh, bash, then sh. Zsh loads the user's `.zshenv` and `.zshrc`, respecting `ZDOTDIR`; bash loads `~/.bashrc`; sh loads its `ENV` file when set. Private integration files delete themselves. Shell names are unique among the open shells of a grant (default `main`, then `shell-2`).
2. Shell integration adds OSC sequences with a per-shell nonce. Terminals do not display them. A prompt hook reports the exit code and working directory. Zsh's `preexec` and bash's `PS0` (4.4 and later) also print a start marker after the echoed command line.
3. `execute` with `shell_id` types the command and Enter. Short printable single-line commands are typed as they are. Other commands (more than 200 characters, more than one line, TAB, control characters or a final backslash) are written to a private file in `/tmp` and sourced, so directory and variable changes still apply. The terminal shows `. '/tmp/.ddb-brain-….sh' # <first line>`. The file deletes itself.
4. The prompt marker ends the command. The result has `command_id`, `status` (the command's status), `exit_code`, `cwd` and the output between the start marker and the prompt marker, as plain text. Without a start marker (sh or bash before 4.4), the output starts after the first line feed of the echo.
5. `read_output` on a shell returns plain text, the shell `status`, `ready`, `cwd`, and `command` with the current or last command. While the cursor is inside a command, output stops at its prompt marker.

A shell runs one command at a time. `execute` is refused while the shell has not shown its first prompt, while Brain's command runs, while a job holds the terminal foreground (for example a program that the operator started), and while the operator has control. `write_stdin` with `"\u0003"` interrupts the current command.

Shells run with `TERM=xterm-256color`, `PAGER=cat`, `GIT_PAGER=cat` and `GIT_TERMINAL_PROMPT=0`. History expansion is off in zsh and bash, and history is not written to the user's history file. Zsh's `PROMPT_SP` is disabled to keep its prompt-padding marker out of command output. An open shell counts as one running command of its target.

Known limits: startup files that later replace the shell's prompt integration can remove the prompt marker, and commands then never end. An unclosed quote leaves the shell at its continuation prompt until Brain sends Ctrl+C. On sh and bash before 4.4, a typed command that wraps can leave part of its echo in the output.

## Terminal tabs and takeover

A terminal viewer opens only when the operator selects **Open in terminal**. Brain commands and shells in one container share one Brain tab in the terminal drawer, next to the shell tabs. When the tab holds more than one entry, a vertical list at its right selects between them (shells first), with a status for each: starting, idle, busy, running, you have control, or how it ended. The view shows the shell name or the command, the container, the user and the directory, live output, and **Stop** (**Close shell** for a shell). Closing the tab, or hiding an entry from the list, never stops a command or shell. **Open in terminal** in the Brain panel reopens any retained entry.

The tab is read-only while Brain has control. Input control is explicit:

1. **Take over** gives terminal input to the operator. The terminal resizes the PTY to its own size.
2. While the operator has control, `write_stdin`, `cancel_execution` and `execute` in that shell are refused. The tool results report `controller: "operator"`.
3. **Hand back to Brain** returns control. Brain can write to an interactive command again.

Brain can always read the output, including everything that the PTY echoes while the operator types. Programs that hide input (password prompts) do not echo it. For a command without Brain input, stdin is `/dev/null`: the operator's keys reach only programs that open `/dev/tty`, and Ctrl+C reaches the command's process group.

The audit log records `take_control` and `hand_back`, never typed input. The WebSocket uses the dashboard session and the same origin checks as the shell terminals. It is not available on the MCP listener. A viewer receives the newest 262,144 characters, then live output, and is closed when it cannot keep up (1 MB queued). At most 8 viewers can watch one command.

## Cancellation

Docker has no API to kill an exec process. The command wrapper prints its process ID before it replaces itself with the login shell. runc starts every exec process as a session leader, so that ID is also the process group ID. A stop then:

1. marks the command `stopping` and refuses further input from Brain and the operator,
2. sends TERM to the process group from a second exec as the same user,
3. waits up to 3 seconds, then sends KILL and waits up to 2 seconds,
4. reports `stopped` only when no process of the group remains, else `stop_unconfirmed`.

A shell uses job control, so each job has its own process group. Stopping a shell therefore signals every process in the shell's session (the session ID in `/proc/PID/stat`), not one process group.

Known limits: processes that leave the group or session (for example with `setsid`), processes that change user, and a reused process group ID after the group has ended.

## Limits

- 16 grants, 16 running commands, 4 running commands per target (an open shell counts as one), 64 retained commands for at most one hour.
- Commands and stdin writes: 16,384 characters. Output: the newest 1,000,000 characters per command; reads return at most 65,536 characters.
- Requests: 1 MiB body, 32 concurrent requests. Browser requests (with an `Origin` header) are refused.

## Brain activity view

On desktop, **Brain** opens a non-modal split pane. The dashboard remains usable beside it. The operator can drag or use the arrow keys to resize the pane, or choose a preset. On small screens the pane fills the screen. Cards, command lines and output boxes stay inside the pane at every width: long lines wrap or truncate, and output scrolls inside its box. On mobile, **Brain** is a tab and a live strip on other tabs links to a running command. The tab uses the native phone list: one group per container, with its commands newest first. A tap opens the command screen with the goal, the command, its output and **Open in terminal**. The mobile Terminals list shows a Brain viewer only after the operator opens it from that command screen. The close button removes the viewer from the list without stopping its command. Open viewer selections remain in memory for the current page session and reset when the page reloads.

On desktop and mobile, the tool history groups tool calls by reported work session by default. The operator can also group by target. The history shows the overall goal, optional chat name, call goal, tool name, time, and safe result summary. A call without a reported goal shows that explicitly. Each session can fold independently. Expand a command in the tool history to see its full command and retained output. A terminal opens only when the operator selects Open in terminal. Manage access shows only active grant controls and warnings, not a second command history. The optional grant intent appears as **Working on**. Expanding a command shows its retained output. Each shell retains its newest 50 commands; the operator output endpoint can read one shell command using `?command=<command_id>`. An idle shell does not count as a running command in this view. On-demand terminal viewers and command processes have separate lifecycles: closing a viewer does not stop a command.

## Audit

The API returns up to 200 retained audit entries, newest first. The activity view associates `read_output`, `write_stdin` and other calls with their execution and shell command when the association is known. It shows refused or failed calls under their container, or outside granted containers when no group matches. There is no separate duplicate activity list. stdin content and command output are never recorded in the audit log.

## Follow-ups

- Bind grants to a workspace or ticket, so `list_targets` can explain why a target matches a task.
- Replace the hand-written JSON-RPC layer with the MCP TypeScript SDK if more protocol features are needed.

### Local OpenCode connection

When DevHarbour's built-in OpenCode runtime is enabled, it starts a separate,
loopback-only MCP listener with an ephemeral credential for that runtime. This
listener uses the existing grants, expiry and execution state. It does not
publish the external Brain endpoint or create a grant. If the external listener
is configured, both listeners use the same grant state but separate credentials.
The Agent runs as the dashboard operator and retains local Docker and filesystem
access outside the MCP grant boundary.

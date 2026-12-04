# Terminal engine switcher

Part of [#42](https://github.com/axelthas/devharbour/issues/42). Replaces the
selector design of draft PR #44. PR #44 stays a technical reference for the engine adapters.

![Terminal engine switcher](terminal_engine_switcher.svg)

## Goal

The operator switches the terminal engine of an open shell tab on the fly, with one
control. The engines are xterm.js, Wraith (xterm API), Wraith native (libghostty-vt), and
wterm. xterm.js stays the default.

## Behavior

1. The engine switcher is in two places:
   - The **DevHarbour Terminal** app: on the right of the tab bar. It shows the engine of the
     active shell tab. Brain tabs keep xterm.js and show no switcher.
   - The **Terminal** app of each devcontainer and Docker container in the dock: on the right
     of the tab bar. It shows the engine of the active tab. These tabs start with wterm.
2. The switcher is visible only when a shell tab is active and its shell runs.
3. The switcher opens a menu on the side of the button with more room: below a header at the
   top of the page, above a bar at the bottom. The menu is aligned with the right edge of the
   button and stays inside the viewport. The menu lists the four engines. Each item shows the
   engine name and its core and renderer on one line.
4. When the operator selects an engine, the active tab replaces its browser viewer in
   place. The PTY keeps running. The new viewer attaches by session ID and replays retained
   output. The dashboard does not resend the start command or user input.
5. After a switch, keyboard focus goes to the new viewer.
6. In the DevHarbour Terminal, the selected engine also applies to new shell tabs. The browser
   stores this choice in `localStorage` key `devcontainer-dashboard-terminal-engine`. Other
   open tabs keep their engine. In a container Terminal app, a new tab uses the engine of the
   active tab, and a restarted tab keeps its engine. A tab that reattaches after a page reload
   starts with wterm again.
7. The menu footer shows the core and renderer that actually started.
8. When an engine runs a fallback renderer (for example Wraith without WebGPU), the switcher
   shows an amber dot. The menu footer gives the reason.
9. When an engine cannot start, the pane shows the reason and a **Use xterm.js** action. The
   PTY keeps running.
10. Every OpenCode TUI viewer uses wterm and has no switcher: the **Agent** app, the `/ai`
    viewer, and the OpenCode TUI app of a devcontainer. xterm.js renders the OpenCode TUI
    incorrectly. When wterm cannot start, the pane shows the reason without a fallback action.

## Removed from the PR #44 design

- Engine items in **Open with** menus.
- The separate **New** and **This terminal** selectors.
- Engine badges on every tab.
- The engine selector in the OpenCode TUI window. OpenCode TUI viewers always use wterm.

## Out of scope

- Brain terminal tabs. They use read-only input and LF conversion that the adapters do not
  expose yet.
- Bootstrap and devcontainer build log viewers.
- The OpenCode compatibility matrix, performance report, and devcontainer **Open with**
  work in #42.

## Lifecycle rules

- Browser disconnect, drawer collapse, tab close, engine switch, and process exit are
  different events. Only tab close and process exit end a shell. An engine switch only
  disposes the viewer.
- Engine factories mount a viewer only. They do not open sockets, create PTYs, or run
  commands. `TerminalTab` keeps the JSON WebSocket transport, attach-only reconnects, input
  gating, and geometry guards.
- Wraith's own WebSocket transport and wterm WebMCP are not used.

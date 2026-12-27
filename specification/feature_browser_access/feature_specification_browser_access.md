# Brain browser access

## Purpose and scope

The operator can give Brain a signed-in DevHarbour browser. Brain sees the live dashboard and
the DevHarbour services next to it, takes screenshots and recordings, and, with a separate
permission, clicks, types and opens dashboard pages. The use case is training material and
demonstrations from the operator's actual setup. No VNC display is necessary.

This builds on [Brain shell access](../feature_brain_access/feature_specification_brain_access.md),
[display input](../feature_display_input/feature_specification_display_input.md) and
[display recording](../feature_display_recording/feature_specification_display_recording.md).
A browser grant is a grant of kind `browser`. It has no shell.

## Grant

1. The operator opens the Brain pane and selects **Grant browser**.
2. The operator sets the start page (a dashboard path), the duration, and optionally
   **Allow clicks, typing and page navigation**. Input requires an explicit acceptance that
   input acts as the operator.
3. `POST /api/brain/browser` creates a dashboard session for the browser only, starts the
   browser, opens the start page and creates the grant.

Only the authenticated dashboard creates browser grants. Brain cannot create, widen or
extend them. At most one browser grant exists at a time.

- The operator picks the screen size: 1440 x 900, 1920 x 1080 (default) or 2560 x 1440 CSS
  pixels at device scale 1. Screenshots, the page read, the live view and recordings use that
  size. `POST /api/brain/browser` takes an optional `size` and refuses other sizes.

## Trust model

- The operator signs the browser in by approving the grant. The server creates a separate
  dashboard session and sets its cookie in the browser context. Brain never receives the
  password, the token or the cookie.
- With input, Brain acts as the operator in DevHarbour. It can use every dashboard control,
  including terminals, container actions and Settings. The grant marks this as a danger.
- Without input, Brain can capture and record only. It sees the start page and what changes on
  it. It cannot click, type or navigate.
- Screenshots and recordings show everything on the page, including secrets that DevHarbour
  displays.

## Isolation

- Chromium runs in a separate Node process (`scripts/browser-host.mjs`). When the dashboard
  runs as root, the process runs as UID and GID 65534 without supplementary groups, so it
  cannot use the Docker socket. Its environment contains only `PATH`, `HOME`, `TMPDIR`, `LANG`,
  `PLAYWRIGHT_BROWSERS_PATH` and `DEVHARBOUR_BROWSER_HOST_RULES`. `HOME` is a private temporary
  directory.
- The browser server listens on loopback with an unguessable WebSocket path. The dashboard
  connects to it with the Playwright client.
- Every request and WebSocket is checked. The browser loads the dashboard origin, HTTPS
  services of the same tailnet for a MagicDNS origin, or `.localhost` services for a loopback
  dashboard. It blocks all other origins. Service workers, downloads and pop-ups are blocked.
- Requests are checked on the network route. A WebSocket is checked in the page when the page
  creates it, and a refused address throws `SecurityError`. An allowed socket is the native
  WebSocket object, because clients such as noVNC reject a replacement object.
- Chromium resolves only the dashboard host and the hosts of the allowed service origins
  (`--host-resolver-rules`). This limit also holds for workers and for a page that works around
  the page check. It limits hosts, not schemes or ports.
- `navigate_browser` accepts only a path on the dashboard origin.

## Lifecycle

A browser grant ends on expiry, on revocation, or when the browser stops, disconnects or
loses its page. Ending the grant closes the browser, revokes its dashboard session, cancels its
recordings and removes its files. Dashboard shutdown closes every browser.

## Brain tools

- `list_targets` reports `kind: "browser"`, the permissions and the current `location`.
- `capture_screenshot`, `interact_display` and the display recording tools work on the page.
  Viewport pixels (1440 x 900) are display pixels.
- `navigate_browser` opens a dashboard path. It requires input permission.
- `open_shell` and `execute` refuse a browser target.
- `read_browser_page` lists the visible buttons, links, fields, tabs and headings of the page and
  of every visible frame, including cross-origin app frames, with refs such as `e4`, states and
  viewport positions. It requires screenshot permission. Refs belong to the latest read.
- `act_in_browser` clicks, points at, fills, selects, presses keys or scrolls on refs. It
  requires input permission. The drawn pointer glides to each element before it acts, and a
  click shows a pulse. The result lists what was done and a fresh page read.

## Walkthroughs

- The drawn pointer lives in the top document, ignores input and appears in screenshots, the
  live view and recordings. Coordinate input from `interact_display` does not move it.
- Each action from `act_in_browser`, `interact_display` and `navigate_browser` enters a timed
  log of the session. `get_display_recording` and `stop_display_recording` of a browser
  recording return `actions`: what Brain did, in seconds from the first frame, for narration.
- The Brain pane shows a live view of the browser at about four frames per second
  (`GET /api/brain/browser/live`, MJPEG for the signed-in operator), a link to open it larger
  and **Stop**, which revokes the grant.
- The request hook refuses every `/api/brain/` request from the dashboard session of a Brain
  browser, so the browser cannot grant itself access, approve its own requests or watch itself.

## Limitations

- The browser does not see DevHarbour services on origins outside the allowed set.
- One browser grant at a time, with one page.
- The page read sees open shadow DOM only through its host and does not list canvas content;
  use `capture_screenshot` for visual questions.

## Verification

- `npm run test:brain` includes `scripts/tests/brain-browser.test.mjs`: origin policy, path
  checks, key names, refused shells and navigation without input, and grant end on revoke or
  on a closed page.
- `scripts/tests/brain-browser-smoke.mjs` runs in a disposable built dashboard with a fixture
  password and MCP token. It grants a browser, captures, navigates, scrolls, records an MP4,
  checks the browser host identity, revokes the grant and checks that the host stopped.
- `scripts/tests/brain-browser-page-smoke.mjs` runs real Chromium in the built runtime image against
  a fixture stage page with a cross-origin app frame: page read, Maximize click, fill and click
  inside the frame, drawn pointer, live JPEG and action log.

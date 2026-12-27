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
  cannot use the Docker socket. Its environment contains only `PATH`, `HOME`, `TMPDIR`, `LANG`
  and `PLAYWRIGHT_BROWSERS_PATH`. `HOME` is a private temporary directory.
- The browser server listens on loopback with an unguessable WebSocket path. The dashboard
  connects to it with the Playwright client.
- Every request and WebSocket is checked. The browser loads the dashboard origin, HTTPS
  services of the same tailnet for a MagicDNS origin, or `.localhost` services for a loopback
  dashboard. It blocks all other origins. Service workers, downloads and pop-ups are blocked.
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

## Limitations

- The browser does not see DevHarbour services on origins outside the allowed set.
- One browser grant at a time, with one page.

## Verification

- `npm run test:brain` includes `scripts/tests/brain-browser.test.mjs`: origin policy, path
  checks, key names, refused shells and navigation without input, and grant end on revoke or
  on a closed page.
- `scripts/tests/brain-browser-smoke.mjs` runs in a disposable built dashboard with a fixture
  password and MCP token. It grants a browser, captures, navigates, scrolls, records an MP4,
  checks the browser host identity, revokes the grant and checks that the host stopped.

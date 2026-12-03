# Desktop app shell and Brain pane

Builds on [Service identity and launch](../feature_service_identity/feature_specification_service_identity.md).

## Purpose and scope

Operators can open container web services in the desktop dashboard instead of
opening a browser tab for each service. The left dock switches the main area
between Home and open services. The Brain pane on the right and the terminal
bar at the bottom remain available while the operator switches.

The [interactive mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-127532?version=2)
illustrates the layout. Activity, app screens, and shell output in the mockup
are simulated. The requirements below govern production behavior.

## Behavior

### Home and service launch

- Home must retain the existing status, devcontainer, local workspace,
  Bootstrap, Docker Services, and operator controls. Returning Home must not
  reload open services or reset the Home scroll position within the session.
- The shell must use the server-resolved display name, icon, and identity from
  [Service identity and launch](../feature_service_identity/feature_specification_service_identity.md).
  Opening a compatible service from its existing service controls must select
  it in the main area and add or select its dock entry. Group entries by their
  owning container. Do not add an entry merely because a service was discovered.
- Explicit new-tab actions take precedence. A saved **Open directly in a new
  tab** preference also takes precedence over the default **Prefer DevHarbour**.
  Provide a visible **Open in new tab** action and support Ctrl/Cmd-click and
  middle-click. Preserve the validated standalone launch path and prevent the
  new tab from controlling the dashboard through its opener.
- The selected service must have a bookmarkable route. Back, Forward, and
  reload must select the route's service after server validation or show a
  recovery state. A poll must not attach an old entry to a different service
  just because it got the same host port.
- On switch, keep the previous compatible app mounted and sized but hidden
  and out of focus and accessibility navigation. The cap is six loaded apps per browser tab. At the cap, unload the least recently used
  inactive app, visibly distinguish it from a loaded app, and load it again
  on selection. Unloading or reloading a service is separate from closing a
  terminal or stopping a Brain command.

### Brain and terminals

- The Brain dock control must show the current grant count when Brain is
  enabled and open or close the right pane without changing the selected app.
  The pane must keep the existing grant scope, time left, activity, filters,
  Extend, Revoke, and shell handoff flows.
- When an app's container has a grant, the app bar must show its grant status
  and let the operator reveal that grant. Otherwise, use the existing reviewed
  grant flow. Opening a service, opening the pane, and selecting a grant must
  never create or extend a grant.
- When **Follow app** is on, an app switch selects its container's matching
  grant if one exists. Without a match, do not imply access to that container.
  When it is off, keep the operator's selection. On narrower desktop screens,
  the pane can overlay the service rather than squeezing it out of view.
- Switching apps, hiding the Brain pane, and collapsing the terminal drawer
  must not stop commands, close a shell, or change who controls its input.
  **Open shell** must reveal the existing shell tab. Explicit stop and revoke
  keep the semantics in [Brain shell access](../feature_brain_access/feature_specification_brain_access.md).

### Failure and recovery

- Embed only validated services that meet the isolated-origin policy in the
  initial release. Do not embed a service on the dashboard's own origin in
  the persistent shell. Preserve upstream frame protections and existing
  access rules. A same-origin wrapper pins the inner frame to the validated
  HTTPS origin and does not permit top-level navigation. Do not treat the
  iframe load event as proof of compatibility. Browsers do not report every
  cross-origin framing failure to the dashboard, so the app bar always offers
  a new-tab action when it has a valid destination.
- If a service cannot be embedded, explain why when known and offer a
  validated new-tab destination when available. Keep the current app visible
  when the operator opens a service in a new tab. A stopped, removed or
  unapproved service must not render a stale frame. Offer retry or return to
  Home as appropriate; do not invent an unvalidated URL.

## Interfaces and constraints

- The [server viewer resolver](../../src/lib/server/serviceViewer.ts) validates
  route selection and launch targets against live Docker state and the current
  service policy. A route key identifies the service; it is not authorization.
  The shell uses `/apps/<service-ref>/<port>`. The server computes the reference
  from the service override key and, where present, the Compose replica number.
  It rejects ambiguous references rather than choosing a matching container.
  Do not put workspace paths, gateway secrets, or origin credentials in shell URLs.
- Initial page data and subsequent container polling must agree on service
  identity. On recreation, re-resolve the same identity and use the new target
  only after validation. Never restore a stale iframe URL from browser storage.
- One authenticated desktop shell must own the service selection, frame cache,
  Brain pane and terminal UI state. Preserve standalone `/service`, existing
  direct launches, the Brain MCP listener and grant authority, and terminal
  WebSocket authentication. Do not retain frames on logout or session expiry.

## Out of scope

Mobile layout changes, cross-origin app rewrites, changes to Docker publishing,
Brain authorization, a new terminal protocol, and cross-device dock sync.

## Verification

The [desktop shell browser checks](../../src/lib/testing/app-dock.e2e.ts) use disposable app fixtures and the compiled custom server.

- In the built custom server, open a permitted service from Home, switch to
  another app, then return. Verify the first app's local state and live
  connection survive until it is explicitly unloaded or evicted. Check Home,
  Back, Forward, bookmarked routes, and reload.
- Use disposable services: a permitted isolated service, a frame-denied
  service, and a service that stops or is recreated with a different binding.
  Verify safe fallback, no stale frame, and no cross-instance identity mix-up.
  Check an explicit new-tab click, the saved direct-launch preference, a
  blocked port, and a disabled gateway.
- Open a real terminal shell and a Brain shell in the production build. Switch
  apps with the Brain pane open, toggle **Follow app**, hide the pane and
  reveal the shell from activity. Verify the same connection, controller and
  grant. Verify logout removes the frame and that the mobile and standalone
  viewer flows still work.

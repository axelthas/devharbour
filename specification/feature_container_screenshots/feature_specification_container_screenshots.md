# Container screenshots

## Purpose and scope

A DevHarbour operator can capture one view-only image of a running development or sandbox container's VNC display. This does not open an interactive desktop session.

## Behavior

- The dashboard must show **Screenshot** on supported running container rows when Docker reports TCP port 5904. This includes an exposed but unpublished port. A matching devcontainer also shows the action in Local Workspaces.
- **Screenshot** must open a viewer and request one frame. The operator can change quality, recapture, brighten or download the image. The viewer must show image dimensions and offer an actual-size view. If capture fails, the viewer must show an error and offer a retry.
- Brain must receive a screenshot only if the operator opted in when granting access to that container. The option starts unchecked. The grant must still cover the same container run when the image is returned.

## Interfaces and constraints

- The [operator endpoint](../../src/routes/api/containers/%5Bid%5D/screenshot/+server.ts) requires an authenticated same-origin POST. The [Brain tool](../../src/lib/server/brain/tools.ts) accepts a grant ID, not an address or port, and returns a JPEG image result.
- **Compact** limits the longest edge to 960 pixels (JPEG quality 65). **Balanced** limits it to 1920 pixels (quality 85, dashboard default). **Full resolution** preserves the source dimensions (quality 96, API value `native`). The existing framebuffer size limit still applies.
- Brain defaults to `native` for dashboard links and `compact` for inline images and connector downloads. If the selected image exceeds the MCP size limit, the tool must report the limit without silently reducing quality. Use the dashboard download for larger images.
- The server uses the target's Docker IPv4 endpoint and fixed TCP port 5904. The VNC server must support RFB 3.8 and offer security type None. DevHarbour does not publish or open any ports as part of capture.
- `capture_screenshot` accepts an optional `crop` region in display pixels and reports `display`, `region` and `image_size`.
- Capture uses a shared session and sends no keyboard, pointer or clipboard events. DevHarbour does not persist the image. Brain's image result can be retained by the MCP client.

## Out of scope

Password-protected VNC, noVNC browser screenshots, and recording. Pointer and key input is a separate permission: see [display input](../feature_display_input/feature_specification_display_input.md).

## Verification

Use a disposable test display with known colours. Verify the viewer, download and failure state. Verify that shell-only grants cannot capture and that ending a grant prevents further capture.

## Connector file handoff

- Refresh tool discovery after deploying the update. For the original, call `capture_screenshot` with `quality: "native"` and `delivery: "file"`. `delivery: "inline"` still returns MCP image content within the existing size limit.
- Read `structuredContent.file`: `path`, `filename`, `mimeType`, `sizeBytes`, and `expiresAt`. Resolve the path on the configured MCP origin and accept only `/mcp/screenshot-files/<48 lowercase hex digits>`. Fetch it through the same connection with its existing bearer credential. Do not pass the URL or credential to the browser, follow redirects, or forward credentials to another origin.
- The listener returns JPEG bytes without an extra resize or encode. The reference is single-use and expires after at most two minutes. The listener rechecks the grant and container run before handing over bytes. The listener never writes the file to disk.
- The connector must stage the downloaded bytes and attach them to the reply. DevHarbour supplies the file but does not have workspace attachment credentials. Verify by opening the inline image and downloading the original, then checking that a 3840 × 2160 source remains 3840 × 2160.

## Browser screenshot links

- Set the dashboard's `ORIGIN` to its browser-reachable HTTP or HTTPS origin (prefer HTTPS for remote use). This is the dashboard origin, not the MCP endpoint. With it configured, a screenshot call defaults to a native-resolution dashboard link and returns no image data in MCP. Clients with the older tool schema can use this default. Without `ORIGIN`, the default remains an inline image.
- A link opens the existing captured frame. DevHarbour requires a dashboard login for the viewer, image and original download. A link is not a credential. DevHarbour does not route the viewer through the MCP listener or open another port.
- The link expires after at most five minutes, or earlier when the grant ends or the container run changes. Preview and download do not consume the reference. The dashboard returns the same JPEG bytes captured by the tool, with no additional resizing.

## One-time HTTPS links

- Public delivery is off by default. In the managed DevHarbour JSON config, set `settings["brain-public-screenshots"]` to `true`, or enable **One-time public screenshot links** in Settings and apply the change to recreate DevHarbour. This requires the existing public Brain HTTPS `/mcp` endpoint. An absent key, `false`, or an unreadable or malformed config leaves sharing off. There is no environment-variable override. The setting does not create a Funnel or open a new port.
- With the setting enabled and a valid public endpoint, the screenshot tool defaults to `delivery: "public"` with native quality so older connectors can use it. Explicit `link`, `inline` and `file` modes retain their existing behavior.
- The returned URL is a credential for one GET of this frame only. It expires after 60 seconds at most. Expiration, grant revocation or a container restart prevents download. The authenticated MCP route and private file route still require their bearer credential.
- Fetch immediately from the intended attachment flow. Do not post the URL to chat, send it to a preview service, or log it. A preview GET can consume it. Store the resulting attachment only in the requested destination.

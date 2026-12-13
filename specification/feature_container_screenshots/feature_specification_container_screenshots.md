# Container screenshots

## Purpose and scope

A DevHarbour operator can capture one view-only image of a running development or sandbox container's VNC display. This does not open an interactive desktop session.

## Behavior

- The dashboard must show **Screenshot** on supported running container rows when Docker reports TCP port 5904. This includes an exposed but unpublished port.
- **Screenshot** must open a viewer and request one frame. The operator can recapture, brighten or download the image. If capture fails, the viewer must show an error and offer a retry.
- Brain must receive a screenshot only if the operator opted in when granting access to that container. The option starts unchecked. The grant must still cover the same container run when the image is returned.

## Interfaces and constraints

- The [operator endpoint](../../src/routes/api/containers/%5Bid%5D/screenshot/+server.ts) requires an authenticated same-origin POST. The [Brain tool](../../src/lib/server/brain/tools.ts) accepts a grant ID, not an address or port, and returns a JPEG image result.
- The server uses the target's Docker IPv4 endpoint and fixed TCP port 5904. The VNC server must support RFB 3.8 and offer security type None. DevHarbour does not publish or open any ports as part of capture.
- Capture uses a shared session and sends no keyboard, pointer or clipboard events. DevHarbour does not persist the image. Brain's image result can be retained by the MCP client.

## Out of scope

Password-protected VNC, noVNC browser screenshots, recording, and interactive remote control.

## Verification

Use a disposable test display with known colours. Verify the viewer, download and failure state. Verify that shell-only grants cannot capture and that ending a grant prevents further capture.

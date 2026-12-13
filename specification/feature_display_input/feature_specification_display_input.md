# Display input

## Purpose and scope

An operator can let Brain click, scroll and type on the VNC display of one granted container. Brain sends a short list of actions and receives a screenshot of the result in one tool call. This builds on [container screenshots](../feature_container_screenshots/feature_specification_container_screenshots.md) and uses the same display requirements.

## Permission

- When the operator selects **Grant Brain** for a container with a supported display, the regular grant includes screenshots and pointer and keyboard input. The review dialog shows this before approval. There is no separate checkbox.
- The [grant API](../../src/routes/api/brain/grants/+server.ts) derives display access from live Docker metadata. A container without a supported display receives neither display permission. Automatic web app draft grants do not receive display access.
- `list_targets` must report `input_allowed: true` only for a grant with both permissions. `interact_display` must refuse a grant without screenshot permission or without input permission.
- The server must check the grant again after the VNC handshake and before it sends the first input event. If the grant ended, expired or the container run changed, no input is sent. The grant is checked again before the image is returned.

## Brain tool

- `interact_display` accepts `target_id`, `actions`, `settle_ms`, and the screenshot options `quality`, `brighten`, `delivery` and `crop`. It returns the capture in the same delivery modes as `capture_screenshot`.
- An action is one of:
  - `move` with `x`, `y`.
  - `click` with `x`, `y`, optional `button` (`left`, `middle`, `right`) and `count` (1 or 2).
  - `hold` with `x`, `y`, and optional `button` (`left`, `middle`, or `right`; defaults to `left`). Use it as the final action. The server presses without moving, waits for `settle_ms`, captures while held, then releases even if the frame read fails and the connection is still open. Do not set `capture_while_dragging` for a `hold`.
  - `drag` with `x`, `y`, `to_x`, `to_y`, and optional `button` (`left`, `middle`, or `right`; defaults to `left`).
  - `scroll` with `x`, `y`, `direction` (`up`, `down`, `left`, `right`) and `amount` (1 to 20).
  - `type` with `text` of 1 to 200 characters. Newline sends Return and tab sends Tab. Other control characters are refused.
  - `key` with one character or a named key (Return, Escape, Tab, BackSpace, Delete, Insert, Home, End, page keys, arrow keys, Space, F1 to F12), and optional `modifiers` (`ctrl`, `shift`, `alt`, `super`).
  - `wait` with `ms` of at most 2000.
- A call contains 1 to 20 actions, and its `wait` actions total at most 5000 ms. `settle_ms` (0 to 3000, default 500) is the wait after the last action and before the capture.
- `capture_while_dragging: true` requires a final `drag` action. The server holds the selected button at the endpoint during `settle_ms` and frame capture. It releases the button after the frame read, including when the read fails. With the option off, the server releases it before capture.
- Coordinates are full display pixels. The server refuses a position or crop outside the display before it sends any input. Both display tools report `display`, `region` and `image_size`, so Brain can convert image pixels to display pixels.
- `crop` (`x`, `y`, `width`, `height`) captures one region of the display. The quality preset applies to the region, so a small region keeps full detail at a small size.

## Interfaces and constraints

- Input uses the RFB 3.8 shared session of the capture: PointerEvent and KeyEvent messages only, with X11 keysyms. Latin-1 characters use their code point. Other Unicode characters use `0x01000000` plus the code point.
- Every press has a matching release. After the actions, and after a failure during the actions, the server releases the pointer buttons and the Ctrl, Shift, Alt and Super keys.
- The server sends no clipboard messages and transfers no files. It discards clipboard text and bell messages from the VNC server.
- The audit log records each action with its coordinates. It records typed text by its length only, and a single-character key without its character.
- The tool annotation is destructive. Input can change data or start operations in the applications on the display. Brain must send only the input that the user asked for.

## Out of scope

Password-protected VNC, clipboard transfer, file transfer, continuous remote control, and input without a screenshot permission. See [display recording](../feature_display_recording/feature_specification_display_recording.md) to capture a video across calls.

## Verification

- Run [display input tests](../../scripts/tests/display-input.test.mjs). A local fake RFB server records client messages. The tests verify limits, encoding, bounds, crop, authorization before input, and that a refused or out-of-display call sends no input.
- Run the Brain MCP tests. They verify the permission combinations and `input_allowed` in `list_targets`.
- On a disposable test display, approve a regular grant and verify that both display capabilities are listed. Click a harmless control, type into a text field, and confirm the returned screenshot shows the result. Revoke the grant and confirm that the next call is refused.

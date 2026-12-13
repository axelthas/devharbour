# Display recording

## Purpose and scope

Brain can record a supported container display while an operator or an authorized
Brain tool interacts with it. Recording sends no pointer or keyboard input. It
uses the display eligibility and screenshot permissions in
[container screenshots](../feature_container_screenshots/feature_specification_container_screenshots.md).

## Behavior

- `start_display_recording` accepts a `target_id` with screenshot permission.
  It returns a `recording_id` immediately, before VNC and the encoder are ready.
  Use `get_display_recording` to wait for `recording` before starting a gesture.
- `max_seconds` defaults to 60 and accepts 1 to 300. The limit starts when the
  job is accepted. `fps` defaults to 5 and accepts 1 to 10. Recording requests
  frames at the selected cadence and repeats the previous frame when a read
  misses a frame slot.
- `crop` optionally selects a rectangle in native display pixels, at least 2 by
  2 pixels. A crop requests only that region from VNC. The encoded output fits
  within 1920 by 1080 pixels and preserves the aspect ratio.
- `stop_display_recording` requests finalization. The duration limit also
  requests finalization. Poll `get_display_recording` for `ready` or `failed`.
  A repeated stop does not restart the job or create another file.
- `ready` returns a download reference for a silent H.264 MP4. An encoder,
  display, or size-limit failure must not expose a partial file.

## Interfaces and constraints

- The authenticated MCP listener owns the recording. Use the same listener for
  status, stop, and file download. The service checks the grant and container
  run before and during recording and again before downloading the file.
- The listener permits one active recording per container, two active recordings
  in total, and four retained jobs. A recording file must be smaller than 64 MiB.
- Files live in private temporary directories. Completed files expire after
  two minutes or at grant expiry, whichever comes first. Revocation or target
  restart removes download access and cancels any active recording. An authorized
  download in progress stops when access is revoked.
- Use [display input](../feature_display_input/feature_specification_display_input.md)
  separately if the operator asked for input. Recording does not add input permission.

## Out of scope

Audio, public links, permanent storage, and resuming a recording after a DevHarbour restart.

## Verification

- Run `npm run test:brain`. The recording tests cover stop, automatic
  finalization, revocation, encoder failure, and bearer-only delivery. The RFB
  tests verify multiple cropped frames on one read-only connection.
- On a disposable VNC display, start a recording, wait for `recording`, and
  perform a harmless hold or drag. Stop, wait for `ready`, download the MP4, and
  verify that it plays and shows the complete gesture.

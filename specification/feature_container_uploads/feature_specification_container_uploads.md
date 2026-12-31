# Container file uploads

## Purpose and scope

Operators and authorized MCP clients can deliver files to running containers without a shell command. DevHarbour stores bytes, not executable actions.

## Behavior

- On desktop, an operator can select **Upload** or drop files on a running container row, whether or not it has a Brain grant. The row shows progress and the paths from this page session. On mobile, the container details offer a file picker. Brain activity shows recent AI uploads but has no duplicate Upload control.
- An external MCP client can call `prepare_file_upload` for a live container grant, then PUT exactly one file as raw `application/octet-stream` to the returned URL. This works with either a manual grant or Autogrant. It needs no additional approval in DevHarbour. The MCP listener must have a configured HTTPS URL reachable by the sender.
- Files go into `~/.devharbour/inbox/<UTC date>/` inside the selected container. The upload uses the container's normal remote user, or the identity in the AI grant. The result gives the absolute path. An existing name stays intact. A duplicate gets a numeric suffix.
- The server checks the target run and, for AI uploads, the live grant before publishing. Interrupted or incomplete uploads do not publish a file. This does not remove files from completed uploads. Revoking an AI grant does not stop an operator's upload.

## Interfaces and constraints

The authenticated dashboard route streams one file at a time from the browser. The AI link expires after at most 10 minutes or when its grant ends, whichever happens first. It can be used only once. Files are limited to 256 MiB. A compatible container needs a writable home directory, `sh`, and standard filesystem utilities including hard-link support. DevHarbour does not unpack, execute or overwrite uploads. AI upload results appear in Brain activity without recording the upload URL or the contents.

## Out of scope

Configurable AI approvals, changing the reach of automatic grants, artifact runners, shared inbox history, and importing an arbitrary URL are out of scope.

## Verification

Use a disposable container. Upload the same binary file twice and verify each result against the source. Upload to a manually granted and an automatically granted container. Verify that a revoked grant and an incomplete PUT leave no published file. Verify that dashboard upload still works without a grant.

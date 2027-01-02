# MCP gateway

DevHarbour exposes explicitly approved upstream MCP tools on its existing `/mcp` endpoint. Agents do not connect to the upstream directly. The private Local AI listener and the optional Remote MCP listener have independent exposure policies. An upstream prefix yields stable names such as `jenkins__getJob`.

## Host configuration

On a managed installation, an authenticated dashboard operator can add a Streamable HTTP connection in Settings. DevHarbour saves connection details in `mcp-upstreams.json` beside the instance config (mode `0600`). No target file is needed. The same manifest may also be maintained on the host.

For **Basic**, enter the username and password or API token. For **Bearer token**, enter the token. For **None**, leave credentials unset. DevHarbour writes credentials to a private file and never returns them in Settings responses. You do not need to edit any file. Existing host-supplied `mcp-upstream-<id>.token` files still work.

To submit credentials, open DevHarbour over HTTPS or local loopback. Authenticated upstreams require HTTPS with a certificate trusted by DevHarbour. Redirects are refused. Only a human dashboard session can configure the upstream URL or credentials. Agents can call only approved tools.

1. Open **Settings > MCP gateway > Add connection**. Enter a connection ID, the complete MCP endpoint URL, and the authentication type. Enter a username for Basic authentication. Select **Save connection**. DevHarbour creates or updates `mcp-upstreams.json`. The connection starts disabled with no tool approvals. No restart is necessary.
2. Select **Manage tools** on the connection. The tool sheet discovers tools without calling or exposing them. **Test connection** in the connection menu (**⋯**) does the same without opening the sheet.
3. Enable the connection, choose **Local AI**, **Remote MCP**, or both, and select the exact tools to allow. **Filter tools** narrows the list. **Select all** and **Clear selection** change only the tools that the filter shows. **Selected only** shows the current selection. Start with a least-privilege service account and a single read tool.
4. Select **Apply changes**. Review any new remote exposure before confirming. All clients with the shared Remote MCP token get the same approved remote tools.

Apply writes the policy to the private manifest and updates the catalog used by the existing listeners without restarting DevHarbour. A stale edit is rejected: discard the draft, reload, and edit against the new policy. A failed discovery leaves the policy unchanged. Removing access does not require a successful upstream connection. A call already in progress can still finish. MCP clients that cache their tool catalog may need to refresh or reconnect.

Do not edit the manifest on the host while an operator is applying browser policy changes. The page lists saved policy, not runtime health. **Test connection** discovers tools without changing the manifest, exposing tools, or calling an upstream tool. If an upstream was unavailable at startup, test it once it recovers and apply its policy to publish it, or restart DevHarbour. The gateway does not automatically replay a failed tool invocation.

## Remove a connection

Open the connection menu (**⋯**) and select **Remove connection**. Confirm in the dialog. DevHarbour unpublishes the connection's tools at once, removes it from `mcp-upstreams.json`, and deletes the credential or OAuth token that Settings stored for it. A host-supplied `mcp-upstream-<id>.token` file stays. Nothing changes on the upstream server. A stale removal is rejected like any other edit.

## OAuth sign-in

Select **OAuth** when adding a connection. Enter an HTTPS issuer URL, a pre-registered public client ID, and any scopes the provider requires. Register the callback URL shown in Settings. DevHarbour supports authorization code with PKCE (S256) and requires the issuer metadata, authorization endpoint, and token endpoint to use the same HTTPS origin. Public client registration and authorization must allow the exact callback and MCP resource.

Save the disabled connection. Select **Sign in to OAuth**, approve at the provider, and select **Continue to DevHarbour**. DevHarbour completes sign-in only in the original dashboard session. The access token is stored privately and bound to the connection. Test the connection and approve tools separately. For an expired token, disable the connection, sign in again, and reapply its policy. This version does not support dynamic registration, confidential clients, or automatic refresh.

## Edit a connection

Select **Edit connection** to change its URL or authentication. The ID does not change. For Basic or Bearer authentication, enter a fresh credential. Stored credentials are never returned to the browser. A saved edit disables the connection immediately. Credential rotation alone preserves the tool and listener selections. Changing the URL or authentication settings clears those selections. Test the connection and re-enable it under **Manage tools**. Sign in again after changing OAuth settings.

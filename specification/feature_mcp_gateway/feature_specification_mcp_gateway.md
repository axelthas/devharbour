# MCP gateway

DevHarbour exposes explicitly approved upstream MCP tools on its existing `/mcp` endpoint. Agents do not connect to the upstream directly. The private Local AI listener and the optional Remote MCP listener have independent exposure policies. An upstream prefix yields stable names such as `jenkins__getJob`.

## Host configuration

On a managed installation, place `mcp-upstreams.json` beside the instance configuration file. Use a private regular file with mode `0600`. This is a JSON array of at most eight connections. For example:

```json
[
	{
		"id": "jenkins",
		"url": "https://jenkins.example.invalid/mcp-server/mcp",
		"auth": "basic",
		"username": "devharbour-reader",
		"enabled": false,
		"audiences": [],
		"allowed": []
	}
]
```

For `basic` or `bearer` authentication, save the upstream token in the same private directory as `mcp-upstream-<id>.token`, mode `0600`. Do not put a token in the manifest or URL. Authenticated connections require HTTPS with a certificate trusted by DevHarbour. For `none`, no credential file is read. Redirects are refused. The browser cannot supply a URL or a credential file name.

1. Configure an upstream on the host, with `enabled` false and no tool approvals.
2. Open **Settings > MCP gateway** and select **Test connection**. This discovers tools without calling or exposing them.
3. Select **Edit policy**. Enable the connection, select the exact tools to allow, and choose **Local AI**, **Remote MCP**, or both. Start with a least-privilege service account and a single read tool.
4. Select **Apply policy**. Review any new remote exposure before confirming. All clients with the shared Remote MCP token get the same approved remote tools.

Apply writes the policy to the private manifest and updates the catalog used by the existing listeners without restarting DevHarbour. A stale edit is rejected: discard the draft, reload, and edit against the new policy. A failed discovery leaves the policy unchanged. Removing access does not require a successful upstream connection. A call already in progress can still finish. MCP clients that cache their tool catalog may need to refresh or reconnect.

Connection IDs, addresses, authentication and token files remain host-managed. To add or remove an endpoint, or change its address or credentials, update the host configuration and restart DevHarbour. Do not edit the manifest on the host while an operator is applying browser policy changes. The page lists saved policy, not runtime health. **Test connection** discovers tools without changing the manifest, exposing tools, or calling an upstream tool. If an upstream was unavailable at startup, test it once it recovers and apply its policy to publish it, or restart DevHarbour. The gateway does not automatically replay a failed tool invocation.

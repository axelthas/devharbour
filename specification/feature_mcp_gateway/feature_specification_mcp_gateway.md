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
3. Set `enabled` true, add the exact upstream tool names to `allowed`, and choose `local` or `remote` in `audiences`. Start with a least-privilege service account and a single read tool. All clients with the shared Remote MCP token get the same approved remote tools.
4. Restart DevHarbour to load the manifest. The first slice uses a startup catalog. If an upstream is down during startup, restart DevHarbour after it recovers to discover it again. Clients that cache their catalog may need to reconnect.

The page lists host configuration, not a cached runtime health state. A test does not edit the manifest or apply tool exposure. If the manifest is missing, no upstreams are enabled. An unavailable upstream does not prevent the built-in tools or other healthy providers from working. The gateway does not automatically replay a failed tool invocation.

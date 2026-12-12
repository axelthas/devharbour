# DevHarbour web app runner

This image provides the version 1 SvelteKit web app template, Node 24, and the
locked dependency cache. It does not grant any service access or expose a port.
DevHarbour must supply the app source, start the build without network access,
and explicitly configure the published or draft container and its origin.

Build the image for development:

```sh
docker build -t devharbour/app-runner:template-v1 integrations/artifact-runner
```

A development instance looks for `devharbour/app-runner:template-v1` by default. Set
`DEVHARBOUR_APP_RUNNER_IMAGE` to use a different locally built tag. A repository checkout
also needs `DEVHARBOUR_APP_TEMPLATE` set to the absolute path to `template/`; the
DevHarbour Dockerfile already includes it.

After building both dashboard outputs, run the disposable local production smoke:

```sh
node scripts/tests/artifact-webapp-smoke.mjs
```

Managed branch builds produce a matching local runner automatically. Release images refer
to the companion image by digest. The release companion must be readable by the Docker
daemon. No live Tailnet settings are changed by the Docker integration test.

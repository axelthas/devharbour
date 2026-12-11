# DevHarbour web app runner

This image provides the version 1 SvelteKit web app template, Node 24, and the
locked dependency cache. It does not grant any service access or expose a port.
DevHarbour must supply the app source, start the build without network access,
and explicitly configure the published or draft container and its origin.

Build the image for development:

```sh
docker build -t devharbour/app-runner:template-v1 integrations/artifact-runner
```

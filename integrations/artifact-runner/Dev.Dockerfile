# Supply the trusted artifact runner image by digest or verified local image reference.
ARG ARTIFACT_RUNNER_IMAGE
FROM ${ARTIFACT_RUNNER_IMAGE}
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git \
    && rm -rf /var/lib/apt/lists/* \
    # The CLI normally patches two system files. Skip those patches on a read-only root.
    && install -d /var/devcontainer \
    && touch /var/devcontainer/.patchEtcEnvironmentMarker /var/devcontainer/.patchEtcProfileMarker
USER node
WORKDIR /app

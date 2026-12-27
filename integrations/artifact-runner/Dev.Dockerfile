# Supply the trusted artifact runner image by digest or verified local image reference.
ARG ARTIFACT_RUNNER_IMAGE
FROM ${ARTIFACT_RUNNER_IMAGE}
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git \
    && rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /app

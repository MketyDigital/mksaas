# Supply a reviewed immutable Node 22 Debian-based image digest; never use latest.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
# Reviewed image build only; guests never run apt or inherit registry credentials.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/*
RUN test "$(node --version | cut -d. -f1)" = "v22" && test -x /usr/local/bin/npm && id node \
    && mkdir -p /workspace /opt/mkety-sandbox \
    && chown node:node /workspace && chmod 0700 /workspace
COPY --chown=root:root --chmod=0555 dist/runner.mjs /opt/mkety-sandbox/runner.mjs
USER node
WORKDIR /workspace
# The SDK starts only fixed runner tasks; the image never holds platform secrets.

# The build wrapper refuses mutable dependency image tags. No model files,
# secrets, GPU runtime, or package downloads are included in this build.
ARG APPROVED_LTX_DEPENDENCY_IMAGE
FROM ${APPROVED_LTX_DEPENDENCY_IMAGE} AS runtime
LABEL org.opencontainers.image.source="https://github.com/Lightricks/LTX-2" \
      org.opencontainers.image.revision="c3a7efb18256cba2d76cc32f5b47811d7c9ad642"
USER root
WORKDIR /opt/mkety-ltx
COPY upstream/packages/ltx-core/src/ /opt/ltx-core/
COPY upstream/packages/ltx-pipelines/src/ /opt/ltx-pipelines/
COPY upstream/LICENSE /opt/mkety-ltx/upstream-LICENSE
COPY runner.py aca_job_entry.py /opt/mkety-ltx/
ENV PYTHONPATH=/opt/ltx-core:/opt/ltx-pipelines \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
RUN python -m py_compile /opt/mkety-ltx/runner.py && ffprobe -version >/dev/null && ffmpeg -version >/dev/null
USER 10001:10001
FROM runtime AS aca-job
ENTRYPOINT ["python", "/opt/mkety-ltx/aca_job_entry.py"]

FROM runtime AS local-runner
ENTRYPOINT ["python", "/opt/mkety-ltx/runner.py"]

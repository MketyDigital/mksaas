#!/bin/sh
set -eu
# No implicit fetch, registry push, GPU deployment or weight acquisition.
revision=c3a7efb18256cba2d76cc32f5b47811d7c9ad642
test "$#" -ge 2 && test "$#" -le 3 || { echo "Usage: sh build.sh APPROVED_LOCAL_LTX_CHECKOUT APPROVED_DEPENDENCY_IMAGE@sha256:DIGEST [local-runner|aca-job]" >&2; exit 1; }
upstream=$1
base=$2
target=${3:-local-runner}
case "$target" in local-runner|aca-job) ;; *) exit 1 ;; esac
printf '%s\n' "$base" | grep -Eq '^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$'
git -C "$upstream" cat-file -e "$revision^{commit}"
test "$(git -C "$upstream" rev-parse HEAD)" = "$revision"
# Build solely from the exact commit archive, not working-tree modifications.
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT HUP INT TERM
mkdir "$context/upstream"
git -C "$upstream" archive "$revision" LICENSE packages/ltx-core/src packages/ltx-pipelines/src | tar -x -C "$context/upstream"
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cp "$here/Dockerfile" "$here/runner.py" "$here/aca_job_entry.py" "$context/"
docker build --network=none --target "$target" --build-arg "APPROVED_LTX_DEPENDENCY_IMAGE=$base" -t mkety-ltx-candidate:local "$context"
docker image inspect mkety-ltx-candidate:local --format '{{.Id}} {{.Config.User}}'

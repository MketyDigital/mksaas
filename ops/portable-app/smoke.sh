#!/bin/sh
# CI/local only: disposable isolated containers; never use real credentials or
# a deployed database. No container registry, cloud login, migration or push.
set -eu
image="${1:-mkety-portable-app:smoke}"
previous="${2:-}"
suffix="$$"
network="mkety-oci-smoke-$suffix"
db="mkety-oci-db-$suffix"
app="mkety-oci-app-$suffix"
cleanup() {
  docker rm -f "$app" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker pull postgres:17-alpine
docker network create --internal "$network" >/dev/null
docker run -d --name "$db" --network "$network" -e POSTGRES_PASSWORD=fixture-password -e POSTGRES_DB=mkety_fixture postgres:17-alpine >/dev/null
i=0
until docker exec "$db" pg_isready -U postgres -d mkety_fixture >/dev/null 2>&1; do
  i=$((i+1)); [ "$i" -lt 30 ] || exit 1; sleep 1
done
start_app() {
docker run -d --name "$app" --network "$network" --cap-drop ALL --security-opt no-new-privileges \
  -e "DATABASE_URL=postgresql://postgres:fixture-password@$db:5432/mkety_fixture" \
  -e MKETY_AUTH_ISSUER=https://identity.example.invalid \
  -e MKETY_AUTH_CLIENT_ID=fixture-client \
  -e MKETY_AUTH_REDIRECT_URI=http://localhost:8080/api/auth/callback \
  -e MKETY_AUTH_POST_LOGOUT_REDIRECT_URI=http://localhost:8080/ \
  -e MKETY_AUTH_SESSION_SECRET=fixture-only-not-a-real-secret-at-least-32 \
  -e MKETY_PUBLIC_AI_ENABLED=false -e MKETY_WORKSPACE_METERED_CHAT_ENABLED=false \
  -e MKETY_WORKSPACE_METERED_STREAM_ENABLED=false -e MKETY_WORKSPACE_METERED_TOOLS_ENABLED=false \
  -e MKETY_STUDIO_AUTH_ENABLED=false -e MKETY_STUDIO_CAPABILITIES_ENABLED=false \
  -e MKETY_STUDIO_IMAGE_ENABLED=false -e MKETY_STUDIO_SPEECH_ENABLED=false \
  -e MKETY_STUDIO_MEDIA_DELIVERY_ENABLED=false -e MKETY_SHARED_JOB_FUNCTIONS_ENABLED=false \
  "$image" >/dev/null
}
start_app
# No published port and no external network. Health probes execute in container.
wait_healthy() {
i=0
until docker exec "$app" node -e 'fetch("http://127.0.0.1:8080/api/health").then(async r=>{if(r.status!==200||(await r.json()).status!=="healthy")process.exit(1)}).catch(()=>process.exit(1))' >/dev/null 2>&1; do
  i=$((i+1)); if [ "$i" -ge 60 ]; then docker logs --tail 30 "$app"; exit 1; fi; sleep 1
done
}
wait_healthy
docker exec "$app" node -e 'if(process.getuid()===0||process.env.SKIP_ENV_VALIDATION)process.exit(1)'
docker exec "$app" node -e 'fetch("http://127.0.0.1:8080/api/studio/images",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}).then(r=>{if(r.status!==404)process.exit(1)}).catch(()=>process.exit(1))'
docker stats --no-stream --format '{{.Name}} CPU={{.CPUPerc}} memory={{.MemUsage}}' "$app" "$db"
# Fixture persistence across application replacement; never reset the DB.
docker exec "$db" psql -U postgres -d mkety_fixture -v ON_ERROR_STOP=1 -c "CREATE TABLE rollback_fixture (marker text NOT NULL); INSERT INTO rollback_fixture VALUES ('retained');"
accepted_image=$(docker image inspect "$image" --format '{{.Id}}')
docker stop "$db" >/dev/null
docker exec "$app" node -e 'fetch("http://127.0.0.1:8080/api/health",{signal:AbortSignal.timeout(30000)}).then(async r=>{if(r.status!==503||(await r.json()).status!=="unhealthy")process.exit(1)}).catch(()=>process.exit(1))'
docker start "$db" >/dev/null
docker rm -f "$app" >/dev/null
image="$accepted_image"
start_app
wait_healthy
test "$(docker exec "$db" psql -U postgres -d mkety_fixture -Atc 'SELECT marker FROM rollback_fixture')" = retained
docker exec "$app" node -e 'fetch("http://127.0.0.1:8080/api/studio/images",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}).then(r=>{if(r.status!==404)process.exit(1)}).catch(()=>process.exit(1))'
echo "Portable app: health, isolation, resource sample and immutable image restart with retained fixture passed."
if [ -n "$previous" ]; then
  previous_id=$(docker image inspect "$previous" --format '{{.Id}}')
  test "$previous_id" != "$accepted_image"
  # Exercise a distinct, previously verified application revision against
  # the same database, including the actual additive runtime control schema.
  docker exec "$db" psql -U postgres -d mkety_fixture -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA saas_template'
  docker exec -i "$db" psql -U postgres -d mkety_fixture -v ON_ERROR_STOP=1 < src/shared/db/migrations/0065_shared_runtime_controls.sql
  docker exec "$db" psql -U postgres -d mkety_fixture -v ON_ERROR_STOP=1 -c "INSERT INTO saas_template.shared_runtime_controls (tenant_id,product,version,changed_at) VALUES ('00000000-0000-4000-8000-000000000001','studio',1,now())"
  docker exec -i "$db" psql -U postgres -d mkety_fixture -v ON_ERROR_STOP=1 < src/shared/db/migrations/0066_shared_runtime_alert_reviews.sql
  docker exec "$db" psql -U postgres -d mkety_fixture -v ON_ERROR_STOP=1 -c "INSERT INTO saas_template.shared_runtime_alert_reviews (control_id,tenant_id,product,policy_version,status,actor,evidence,reviewed_at) SELECT id,tenant_id,product,version,'threshold-reached','fixture-operator',jsonb_build_object('basis','cumulative-ledger-estimate','settledUsdMicros','12'),now() FROM saas_template.shared_runtime_controls"
  reviewed=$(docker exec "$db" psql -U postgres -d mkety_fixture -Atc 'SELECT row_to_json(r)::text FROM saas_template.shared_runtime_alert_reviews r')
  test -n "$reviewed"
  for revision in "$previous_id" "$accepted_image"; do
    docker rm -f "$app" >/dev/null
    image="$revision"
    start_app
    wait_healthy
    docker exec "$app" node -e 'fetch("http://127.0.0.1:8080/api/studio/images",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}).then(r=>{if(r.status!==404)process.exit(1)}).catch(()=>process.exit(1))'
    test "$(docker exec "$db" psql -U postgres -d mkety_fixture -Atc 'SELECT marker FROM rollback_fixture')" = retained
    test "$(docker exec "$db" psql -U postgres -d mkety_fixture -Atc 'SELECT version FROM saas_template.shared_runtime_controls')" = 1
    test "$(docker exec "$db" psql -U postgres -d mkety_fixture -Atc 'SELECT row_to_json(r)::text FROM saas_template.shared_runtime_alert_reviews r')" = "$reviewed"
  done
  echo "Distinct image rollback and forward recovery preserved fixture, additive policy and immutable alert review rows."
fi

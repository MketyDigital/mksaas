# Portable native application candidate (P1.05)

The existing Worker/Vinext deployment path is unchanged. This directory adds a separate Node 22 OCI application build. No Azure login, registry push, deployment, customer DNS, migrations or secrets are needed for the offline test.

```sh
docker build -f ops/portable-app/Dockerfile -t mkety-portable-app:smoke .
sh ops/portable-app/smoke.sh mkety-portable-app:smoke
```

Next standalone output is enabled only for the dedicated native build. Public and static assets are copied explicitly. Build-only SKIP_ENV_VALIDATION is not a runtime setting. The app runs as non-root, with no embedded database or provider credentials. Native Next must keep its direct PostgreSQL connection; Worker continues using Hyperdrive. Blob remains active, R2 remains an explicitly selected standby, not an automatic write fallback. Shared-job Functions are packaged and tested separately; no shared Functions deployment package is replaced.

## Later App Service acceptance (P6.00/P7, not authorized by this file)

Use a reviewed Linux App Service or equivalent OCI host after existing hosting-plan/network/cost isolation review. Pin base images and release image by digest, record dependency/security scans and build-time public configuration. Set container port 8080 (classic custom container WEBSITES_PORT=8080, sidecar target port 8080 where applicable); keep secrets only in runtime protected configuration. Use TLS/private PostgreSQL and explicit managed identity/RBAC, approved encrypted Ops provider connections, health endpoint and private network. No automatic startup migration. Preserve all existing customer feature flags; new product flags default false. Do not attach production DNS, swap slots, publish a registry image or use a shared existing app until owner-approved acceptance.

Rollback: keep previously accepted immutable image digest and runtime configuration; verify the old revision against the additive schema in isolated staging before promotion, then restore that digest/config if needed. Never reverse a populated migration or reset balances. Actual slot/host deployment and rollback receipts are later live acceptance; the current smoke only checks a disposable container and database. Documented references: https://nextjs.org/docs/app/api-reference/config/next-config-js/output and https://learn.microsoft.com/en-us/azure/app-service/configure-custom-container .

The smoke records local container CPU/memory and recreates the application using its immutable local image ID after a disposable database outage. It verifies a retained fixture marker and disabled Studio route. This is restart/recovery evidence, not a cross-version rollback or cloud resource allocation measurement.

CI additionally builds the earlier portable source revision 97bbbf2 using the corrected current Dockerfile (the earlier recipe lacked the vendored dependency). It switches candidate → previous → candidate by distinct image IDs against the same disposable database, preserving a marker and a row in the actual additive 0065 schema. This tests health and disabled route compatibility, not all application queries or a real host rollback.

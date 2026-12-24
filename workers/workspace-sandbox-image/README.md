# AI Workspace isolated runner

Offline build only. This is a guest runner for a reviewed private ACA Sandbox disk image, not a deployment or a host-side execution service.

1. Install the repository's frozen dependencies.
2. Run `node scripts/build-workspace-sandbox-runner.mjs`.
3. For offline acceptance, the existing manually dispatched CI workflow builds a local-only image from a Node 22 Debian base resolved to an immutable digest, reports that digest and the local image ID, and runs a synthetic restore/build/test/run fixture with no network, no added capabilities and no host mounts. This test image is not an approved production image. Only separately authorized P6.00 integration may select and approve a production base/image digest, publish a disk image or provision cloud resources. Never bake credentials, private source, project environment or shared mounts into it.
4. Confirm the sandbox group, disk image identity, actual guest user, private TCP forwarding, deny-all egress, no ambient identity/secrets, idle expiry, independent absolute deadline and permanent deletion using disposable fixtures before connecting customer source.

The runner repeats canonical ZIP validation, restores into a new private workspace and supports explicit run/build/test/preview. A package project must define the requested npm script; installs and pre/post hooks are not performed. A plain builder site has a static copy build, JavaScript syntax check, local HTTP entry check and read-only preview. These are not browser tests or unrestricted dependency installation. No public port is required. The platform must still enforce output, compute, deadline and cleanup outside the guest.

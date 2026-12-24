# AI Workspace isolated runner

Offline build only. This is a guest runner for a reviewed private ACA Sandbox disk image, not a deployment or a host-side execution service.

1. Install the repository's frozen dependencies.
2. Run `node scripts/build-workspace-sandbox-runner.mjs`.
3. With separately authorized P6.00 integration, build the image using a reviewed, digest-pinned Node 22 Debian image. Never bake credentials, private source, project environment or shared mounts into it.
4. Confirm the sandbox group, disk image identity, actual guest user, private TCP forwarding, deny-all egress, no ambient identity/secrets, idle expiry, independent absolute deadline and permanent deletion using disposable fixtures before connecting customer source.

The runner repeats canonical ZIP validation, restores into a new private workspace and supports explicit run/build/test/preview. A package project must define the requested npm script; installs and pre/post hooks are not performed. A plain builder site has a static copy build, JavaScript syntax check, local HTTP entry check and read-only preview. These are not browser tests or unrestricted dependency installation. No public port is required. The platform must still enforce output, compute, deadline and cleanup outside the guest.

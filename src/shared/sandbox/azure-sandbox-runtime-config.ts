import { assertWorkspacePreviewOrigins } from './workspace-preview-origin';

const subscription = '693b87c2-606b-4cd5-8ebb-3b8f36a1a9ad';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function validSandboxIdentity(value: string) { return uuid.test(value); }

/** Shared exact group and image configuration; no provider calls at startup. */
export function workspaceSandboxNativeSettings(env: NodeJS.ProcessEnv) {
  const subscriptionId = env.MKETY_WORKSPACE_SANDBOX_SUBSCRIPTION_ID ?? '';
  const resourceGroup = env.MKETY_WORKSPACE_SANDBOX_RESOURCE_GROUP ?? '';
  const group = env.MKETY_WORKSPACE_SANDBOX_GROUP ?? '';
  const region = env.MKETY_WORKSPACE_SANDBOX_REGION ?? '';
  const diskImage = env.MKETY_WORKSPACE_SANDBOX_DISK_ID ?? '';
  const imageDigest = env.MKETY_WORKSPACE_SANDBOX_IMAGE_DIGEST ?? '';
  const groupSha256 = env.MKETY_WORKSPACE_SANDBOX_GROUP_SHA256 ?? '';
  const evidence = env.MKETY_WORKSPACE_SANDBOX_RUNTIME_ACCEPTANCE_REF ?? '';
  if (subscriptionId !== subscription || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(evidence) ||
      !/^[A-Za-z0-9_-]{1,90}$/.test(resourceGroup) || !/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/.test(group) ||
      !/^[a-z0-9]{2,32}$/.test(region) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(diskImage) ||
      !/^sha256:[a-f0-9]{64}$/.test(imageDigest) || !/^[a-f0-9]{64}$/.test(groupSha256)) {
    throw new Error('Native workspace sandbox runtime configuration unavailable.');
  }
  const origins = { previewDomain: env.MKETY_WORKSPACE_PREVIEW_DOMAIN ?? '',
    platformOrigin: env.MKETY_WORKSPACE_PREVIEW_PLATFORM_ORIGIN ?? '' };
  assertWorkspacePreviewOrigins(origins);
  const allowPackageRegistries = env.MKETY_WORKSPACE_PACKAGE_REGISTRIES_ENABLED === 'true';
  if (allowPackageRegistries && !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(env.MKETY_WORKSPACE_PACKAGE_ACCEPTANCE_REF ?? '')) {
    throw new Error('Registry-only sandbox acceptance unavailable.');
  }
  return { subscriptionId, resourceGroup, group, region, diskImage, imageDigest, groupSha256, origins, allowPackageRegistries };
}

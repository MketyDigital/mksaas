/**
 * Compare the platform's opaque deployment-lookup secret with the Bearer header.
 * The secret has no minimum length or character format; it must only be present
 * and safe to use in an HTTP header.
 */
export function isDeploymentLookupAuthorized(secret: unknown, authorization: string | null) {
  if (typeof secret !== 'string' || secret.length === 0 || /[\r\n]/.test(secret)) return false;
  return authorization === `Bearer ${secret}`;
}

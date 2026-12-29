/** Keep the legacy ceiling unless the dedicated extended-upload gate is accepted.
 * The extended ceiling must not exceed the existing private artifact limit. */
export const STUDIO_STANDARD_UPLOAD_BYTES = 8_000_000;
export const STUDIO_EXTENDED_UPLOAD_BYTES = 24_000_000;

export function studioUploadByteLimit(): number {
  return process.env.MKETY_STUDIO_EXTENDED_UPLOADS_ENABLED === 'true'
    ? STUDIO_EXTENDED_UPLOAD_BYTES : STUDIO_STANDARD_UPLOAD_BYTES;
}

export const STUDIO_LARGE_UPLOAD_BYTES = 96_000_000;
export function studioResumableUploadByteLimit(): number {
  return process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED === 'true' &&
    process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED === 'true' &&
    process.env.MKETY_STUDIO_EXTENDED_UPLOADS_ENABLED === 'true'
    ? STUDIO_LARGE_UPLOAD_BYTES : studioUploadByteLimit();
}

import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { getPublishedPublicChrome } from '@/features/platform-content/server/public-chrome';
import { StudioPortalClient } from '@/features/product-contracts/components/StudioPortalClient';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Mkety Studio', robots: { index: false, follow: false } };

export default async function StudioPortalPage() {
  const requestHeaders = await headers();
  if (requestHeaders.get('host')?.toLowerCase() !== 'studio.mkety.com' ||
    process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true') notFound();
  const briefsEnabled = process.env.MKETY_STUDIO_BRIEFS_ENABLED === 'true';
  const salesEmail = briefsEnabled ? ((await getPublishedPublicChrome()).settings.salesEmail ?? '') : '';
  return <StudioPortalClient briefsEnabled={briefsEnabled} salesEmail={salesEmail} speechEnabled={process.env.MKETY_STUDIO_SPEECH_PORTAL_ENABLED === 'true' && process.env.MKETY_STUDIO_SPEECH_ENABLED === 'true' && process.env.MKETY_STUDIO_CAPABILITIES_ENABLED === 'true'} />;
}

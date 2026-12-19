import { type NextRequest, NextResponse } from 'next/server';

import { completeStudioLogin, studioCookie, studioOrigin, studioStateCookie } from '@/features/product-contracts/server/studio-identity';

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (url.origin !== studioOrigin || !state || !code || request.cookies.get(studioStateCookie)?.value !== state) {
    return new Response(null, { status: 400 });
  }
  try {
    const session = await completeStudioLogin(code, state);
    const response = NextResponse.redirect(studioOrigin);
    const cookie = { secure: true, httpOnly: true, sameSite: 'lax' as const, path: '/' };
    response.cookies.set(studioStateCookie, '', { ...cookie, maxAge: 0 });
    response.cookies.set(studioCookie, session.token, { ...cookie, expires: session.expiresAt });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    return new Response(null, { status: 403 });
  }
}

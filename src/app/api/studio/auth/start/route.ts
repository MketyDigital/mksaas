import { NextResponse } from 'next/server';

import { beginStudioLogin, studioOrigin, studioStateCookie } from '@/features/product-contracts/server/studio-identity';

export async function GET(request: Request) {
  if (new URL(request.url).origin !== studioOrigin) return new Response(null, { status: 404 });
  try {
    const { url, state } = await beginStudioLogin();
    const response = NextResponse.redirect(url);
    response.cookies.set(studioStateCookie, state, { secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600 });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    return new Response(null, { status: 503 });
  }
}

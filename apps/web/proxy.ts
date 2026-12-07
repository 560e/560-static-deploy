import { NextResponse, type NextRequest } from 'next/server';
import { rootPublicSegment } from '../../packages/validation/src/public-site-path';

const forwardedHeaders = ['accept', 'sec-fetch-mode', 'range', 'if-range', 'if-none-match'];

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (!rootPublicSegment(pathname)) return NextResponse.next();
  const destination = new URL(process.env.API_ORIGIN ?? 'http://127.0.0.1:4000');
  destination.pathname = pathname;
  destination.search = search;
  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return NextResponse.rewrite(destination, { request: { headers } });
}

export const config = { matcher: '/:code([a-z0-9]{4,12})/:path*' };

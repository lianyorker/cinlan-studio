import { NextResponse } from 'next/server'

/**
 * The /api prefix had no handler of its own: Next 301s /api to /api/ to add the
 * slash, then 308s back because trailingSlash is off, looping forever. Answering
 * the bare prefix settles it, so probes and SDKs on /api terminate here.
 */
export function GET() {
  return NextResponse.json({ service: 'api', ok: true }, { headers: { 'Cache-Control': 'no-store' } })
}

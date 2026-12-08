import { NextResponse, type NextRequest } from 'next/server'

// Full baseline instead of a bare frame-ancestors, which gave no depth at all.
// 'unsafe-inline' on script-src is the transition state: Next inlines hydration
// bootstrap before a nonce can be plumbed through, mirrors how api ships a nonce.
const CSP_BASE = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://api.fontshare.com",
  "font-src 'self' data: https://fonts.gstatic.com https://cdn.fontshare.com",
  "img-src 'self' data: blob: https:",
  // The local ComfyUI client runs in the browser and uses the documented
  // loopback endpoint - but only exists at all when the local-generation
  // feature flag is on. Gating on the flag rather than NODE_ENV keeps a
  // production server that genuinely runs ComfyUI functional while stripping
  // the loopback allowance (a fingerprint of the ComfyUI integration) from
  // every deployment that has no local runtime.
  "connect-src 'self'" + (process.env.NEXT_PUBLIC_LOCAL_GENERATION_ENABLED === 'true'
    ? ' http://127.0.0.1:8188 http://localhost:8188'
    : ''),
  "media-src 'self' data: blob: https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

function secure(response: NextResponse) {
  // Next dev evaluates webpack bundles; keep unsafe-eval out of production.
  const cspBase = process.env.NODE_ENV === 'development'
    ? CSP_BASE.replace("script-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'")
    : CSP_BASE
  const frameAncestors = (process.env.CINLAN_FRAME_ANCESTORS || "'self'").replace(/[\r\n]+/g, ' ')
  response.headers.set('Content-Security-Policy', `${cspBase}; frame-ancestors ${frameAncestors}`)
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'no-referrer')
  // X-Frame-Options cannot express an external allowlist. Sending DENY here
  // would override the configured frame-ancestors policy used by the API
  // embedding deployment, so only emit it for the default self-only policy.
  if (frameAncestors.trim() === "'self'") response.headers.set('X-Frame-Options', 'DENY')
  else response.headers.delete('X-Frame-Options')
  response.headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
  if (process.env.NODE_ENV === 'production') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  return response
}

function normalizedOrigin(value: string | null) {
  if (!value) return undefined
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

function requestOrigin(request: NextRequest) {
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
    || request.headers.get('host')?.trim()
  if (!host || /[\s\\/]/.test(host)) return request.nextUrl.origin
  const forwardedProtocol = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  const protocol = forwardedProtocol === 'http' || forwardedProtocol === 'https'
    ? forwardedProtocol
    : request.nextUrl.protocol.replace(/:$/, '')
  return normalizedOrigin(`${protocol}://${host}`) ?? request.nextUrl.origin
}

export function middleware(request: NextRequest) {
  const method = request.method.toUpperCase()
  if (request.nextUrl.pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const rawOrigin = request.headers.get('origin')
    const origin = normalizedOrigin(rawOrigin)
    const allowed = (process.env.CINLAN_ALLOWED_ORIGINS || '')
      .split(/\s+/)
      .map((value) => normalizedOrigin(value))
      .filter((value): value is string => Boolean(value))
    const sameOrigin = !rawOrigin || origin === requestOrigin(request)
    if (!sameOrigin && (!origin || !allowed.includes(origin))) {
      return secure(NextResponse.json({ message: 'Origin not allowed' }, { status: 403 }))
    }
  }
  return secure(NextResponse.next())
}

export const config = { matcher: ['/((?!_next/static|_next/image).*)'] }

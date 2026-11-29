/**
 * server/middleware/rate-limit.ts
 *
 * Tiered sliding-window rate limiting middleware across sensitive endpoints:
 * - Admin Auth (login, forgot-password, reset-password): Max 5 req / 60s
 * - Checkout Routes (/api/checkout/*): Max 10 req / 60s
 * - Webhook Routes (/api/webhooks/*): Max 60 req / 60s
 * - Catalog Routes (/api/catalog/*): Max 120 req / 60s
 */
import { checkRateLimit } from '../utils/rateLimiter'

export default defineEventHandler((event) => {
  const url = getRequestURL(event)
  const path = url.pathname || event.path || ''

  let limit = 0
  let windowMs = 60_000
  let bucket = ''

  if (
    path.startsWith('/api/admin/auth/login') ||
    path.startsWith('/api/admin/auth/forgot-password') ||
    path.startsWith('/api/admin/auth/reset-password')
  ) {
    bucket = 'auth'
    limit = 5
    windowMs = 60_000
  } else if (path.startsWith('/api/checkout/') || path === '/api/checkout') {
    bucket = 'checkout'
    limit = 10
    windowMs = 60_000
  } else if (path.startsWith('/api/webhooks/') || path === '/api/webhooks') {
    bucket = 'webhooks'
    limit = 60
    windowMs = 60_000
  } else if (path.startsWith('/api/catalog/') || path === '/api/catalog') {
    bucket = 'catalog'
    limit = 120
    windowMs = 60_000
  }

  // If the path does not match any rate-limited bucket, bypass
  if (!bucket || limit <= 0) {
    return
  }

  // Extract client IP safely behind Railway / Cloudflare reverse proxies
  const clientIp = getRequestIP(event, { xForwardedFor: true }) || 'unknown'
  const key = `${bucket}:${clientIp}`

  const result = checkRateLimit(key, limit, windowMs)

  // Standard rate limit response headers
  setResponseHeader(event, 'X-RateLimit-Limit', String(limit))
  setResponseHeader(event, 'X-RateLimit-Remaining', String(result.remaining))
  setResponseHeader(event, 'X-RateLimit-Reset', String(result.retryAfterSeconds))

  if (!result.allowed) {
    setResponseHeader(event, 'Retry-After', result.retryAfterSeconds)
    throw createError({
      statusCode: 429,
      statusMessage: 'Too Many Requests',
    })
  }
})


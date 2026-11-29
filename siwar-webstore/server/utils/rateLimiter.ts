/**
 * server/utils/rateLimiter.ts
 * In-memory sliding-window rate limiter for blocking brute-force enumeration attacks
 * and API route flooding in persistent Node.js environments (Railway).
 */

interface RateLimitRecord {
  timestamps: number[]
}

const rateLimitStore = new Map<string, number[]>()

/**
 * Sliding-window rate limiter checking a composite key (${bucket}:${clientIp}).
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now()
  const windowStart = now - windowMs

  const timestamps = rateLimitStore.get(key) || []
  // Filter out timestamps outside the current sliding window
  const validTimestamps = timestamps.filter((ts) => ts > windowStart)

  if (validTimestamps.length >= limit) {
    const oldest = validTimestamps[0] || now
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000))
    rateLimitStore.set(key, validTimestamps)
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    }
  }

  // Record valid attempt within window
  validTimestamps.push(now)
  rateLimitStore.set(key, validTimestamps)

  const remaining = Math.max(0, limit - validTimestamps.length)
  const oldest = validTimestamps[0] ?? now
  const retryAfterSeconds = Math.max(0, Math.ceil((oldest + windowMs - now) / 1000))

  return {
    allowed: true,
    remaining,
    retryAfterSeconds,
  }
}

/**
 * Resets the in-memory rate limit store (useful for testing and manual eviction)
 */
export function resetRateLimits(key?: string): void {
  if (key) {
    rateLimitStore.delete(key)
  } else {
    rateLimitStore.clear()
  }
}

// Background cleanup of stale IP/bucket entries to prevent memory leaks during long-running Railway deployments
if (typeof setInterval !== 'undefined') {
  const pruningTimer = setInterval(() => {
    const now = Date.now()
    for (const [key, timestamps] of rateLimitStore.entries()) {
      // Evict entries older than 10 minutes
      const active = timestamps.filter((ts) => ts > now - 600_000)
      if (active.length === 0) {
        rateLimitStore.delete(key)
      } else {
        rateLimitStore.set(key, active)
      }
    }
  }, 60_000)

  if (pruningTimer.unref) {
    pruningTimer.unref()
  }
}

export class InMemoryRateLimiter {
  private store = new Map<string, RateLimitRecord>()
  private windowMs: number
  private maxRequests: number

  constructor(maxRequests = 5, windowMs = 60_000) {
    this.maxRequests = maxRequests
    this.windowMs = windowMs
  }

  /**
   * Evaluates if a request from the given key (e.g. IP address) is permitted.
   */
  check(key: string): {
    allowed: boolean
    remaining: number
    resetSeconds: number
    totalRequests: number
  } {
    const now = Date.now()
    const cutoff = now - this.windowMs
    let record = this.store.get(key)

    if (!record) {
      record = { timestamps: [] }
      this.store.set(key, record)
    }

    // Filter out timestamps outside the current sliding window
    record.timestamps = record.timestamps.filter((ts) => ts > cutoff)

    if (record.timestamps.length >= this.maxRequests) {
      const oldest = record.timestamps[0] || now
      const resetSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000))
      return {
        allowed: false,
        remaining: 0,
        resetSeconds,
        totalRequests: record.timestamps.length,
      }
    }

    // Record the valid attempt within the window
    record.timestamps.push(now)
    const remaining = this.maxRequests - record.timestamps.length
    const oldest = record.timestamps[0]
    let resetSeconds = 0
    if (oldest) {
      resetSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000))
    }

    return {
      allowed: true,
      remaining,
      resetSeconds,
      totalRequests: record.timestamps.length,
    }
  }

  /**
   * Resets limit records (useful for testing or cache eviction).
   */
  reset(key?: string): void {
    if (key) {
      this.store.delete(key)
    } else {
      this.store.clear()
    }
  }
}

/**
 * Singleton rate limiter specifically protecting the guest order lookup portal:
 * Max 5 attempts per 60 seconds per IP address (AC-4).
 */
export const orderLookupRateLimiter = new InMemoryRateLimiter(5, 60_000)

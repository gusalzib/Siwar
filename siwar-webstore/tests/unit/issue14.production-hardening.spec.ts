import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import mongoose from 'mongoose'
import { checkRateLimit, resetRateLimits, InMemoryRateLimiter, orderLookupRateLimiter } from '../../server/utils/rateLimiter'
import rateLimitMiddleware from '../../server/middleware/rate-limit'
import healthCheckHandler from '../../server/api/health.get'
import anonymizeHandler from '../../server/api/admin/gdpr/anonymize.post'
import { Order } from '../../server/models/Order'

// ---------------------------------------------------------------------------
// 1. Hoisted Nitro & H3 Globals Setup
// ---------------------------------------------------------------------------
const { mockH3 } = vi.hoisted(() => {
  const mockH3 = {
    requestIP: '192.168.1.100',
    responseHeaders: {} as Record<string, string>,
    body: {} as any,
  }

  vi.stubGlobal('defineEventHandler', (fn: any) => fn)
  vi.stubGlobal('defineNitroPlugin', (fn: any) => fn)
  vi.stubGlobal('readBody', vi.fn(async () => mockH3.body))
  vi.stubGlobal('getRequestIP', vi.fn(() => mockH3.requestIP))
  vi.stubGlobal('getRequestURL', vi.fn((event: any) => new URL(event.node?.req?.url || event.path || '/', 'http://localhost')))
  vi.stubGlobal('setResponseHeader', vi.fn((event: any, name: string, value: any) => {
    mockH3.responseHeaders[name] = String(value)
  }))
  vi.stubGlobal('createError', vi.fn((opts: { statusCode: number; statusMessage: string }) => {
    const err = new Error(opts.statusMessage) as any
    err.statusCode = opts.statusCode
    err.statusMessage = opts.statusMessage
    return err
  }))

  return { mockH3 }
})

describe('Issue #14: Production Hardening, Bokföringslagen & Railway Ops', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetRateLimits()
    mockH3.requestIP = '192.168.1.100'
    mockH3.responseHeaders = {}
    mockH3.body = {}
  })

  // =========================================================================
  // Phase 1: Sliding-Window Rate Limiting Engine & Middleware
  // =========================================================================
  describe('Phase 1: Rate Limiter Engine & Middleware (server/utils/rateLimiter.ts & server/middleware/rate-limit.ts)', () => {
    it('allows requests within limit and decrements remaining counter', () => {
      const key = 'test:client1'
      const limit = 5
      const windowMs = 60_000

      for (let i = 1; i <= limit; i++) {
        const res = checkRateLimit(key, limit, windowMs)
        expect(res.allowed).toBe(true)
        expect(res.remaining).toBe(limit - i)
      }
    })

    it('blocks subsequent request when limit is exceeded with allowed=false, remaining=0, and positive retryAfterSeconds', () => {
      const key = 'test:client1'
      const limit = 3
      const windowMs = 60_000

      // Exhaust limit
      for (let i = 0; i < limit; i++) {
        checkRateLimit(key, limit, windowMs)
      }

      // 4th request must be blocked
      const blocked = checkRateLimit(key, limit, windowMs)
      expect(blocked.allowed).toBe(false)
      expect(blocked.remaining).toBe(0)
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0)
      expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60)
    })

    it('isolates different composite keys (buckets and IP addresses)', () => {
      const ipA = 'auth:10.0.0.1'
      const ipB = 'auth:10.0.0.2'
      const checkoutA = 'checkout:10.0.0.1'

      // Exhaust ipA
      for (let i = 0; i < 5; i++) {
        checkRateLimit(ipA, 5, 60_000)
      }
      expect(checkRateLimit(ipA, 5, 60_000).allowed).toBe(false)

      // ipB on same bucket is still allowed
      expect(checkRateLimit(ipB, 5, 60_000).allowed).toBe(true)

      // ipA on different bucket (checkout) is still allowed
      expect(checkRateLimit(checkoutA, 10, 60_000).allowed).toBe(true)
    })

    it('preserves backward compatibility with InMemoryRateLimiter and orderLookupRateLimiter', () => {
      expect(orderLookupRateLimiter).toBeInstanceOf(InMemoryRateLimiter)
      const res = orderLookupRateLimiter.check('10.0.0.50')
      expect(res.allowed).toBe(true)
      expect(res.remaining).toBe(4)
      orderLookupRateLimiter.reset('10.0.0.50')
    })

    describe('Rate Limiting Middleware Tiered Rules', () => {
      it('enforces 5 requests / 60s on Admin Auth routes (/api/admin/auth/login)', () => {
        const event = { path: '/api/admin/auth/login' } as any

        // 5 allowed requests
        for (let i = 0; i < 5; i++) {
          expect(() => rateLimitMiddleware(event)).not.toThrow()
        }

        // 6th request throws 429
        expect(() => rateLimitMiddleware(event)).toThrowError('Too Many Requests')
        expect(mockH3.responseHeaders['Retry-After']).toBeDefined()
        expect(mockH3.responseHeaders['X-RateLimit-Limit']).toBe('5')
        expect(mockH3.responseHeaders['X-RateLimit-Remaining']).toBe('0')
      })

      it('enforces 10 requests / 60s on Checkout routes (/api/checkout/create-session)', () => {
        const event = { path: '/api/checkout/create-session' } as any

        // 10 allowed requests
        for (let i = 0; i < 10; i++) {
          expect(() => rateLimitMiddleware(event)).not.toThrow()
        }

        // 11th request throws 429
        expect(() => rateLimitMiddleware(event)).toThrowError('Too Many Requests')
        expect(mockH3.responseHeaders['Retry-After']).toBeDefined()
        expect(mockH3.responseHeaders['X-RateLimit-Limit']).toBe('10')
      })

      it('enforces 60 requests / 60s on Webhook routes (/api/webhooks/stripe)', () => {
        const event = { path: '/api/webhooks/stripe' } as any

        // 60 allowed requests
        for (let i = 0; i < 60; i++) {
          expect(() => rateLimitMiddleware(event)).not.toThrow()
        }

        // 61st request throws 429
        expect(() => rateLimitMiddleware(event)).toThrowError('Too Many Requests')
        expect(mockH3.responseHeaders['Retry-After']).toBeDefined()
        expect(mockH3.responseHeaders['X-RateLimit-Limit']).toBe('60')
      })

      it('enforces 120 requests / 60s on Catalog routes (/api/catalog)', () => {
        const event = { path: '/api/catalog' } as any

        // 120 allowed requests
        for (let i = 0; i < 120; i++) {
          expect(() => rateLimitMiddleware(event)).not.toThrow()
        }

        // 121st request throws 429
        expect(() => rateLimitMiddleware(event)).toThrowError('Too Many Requests')
        expect(mockH3.responseHeaders['X-RateLimit-Limit']).toBe('120')
      })

      it('bypasses non-targeted routes (e.g. /api/health) without rate limiting', () => {
        const event = { path: '/api/health' } as any
        for (let i = 0; i < 200; i++) {
          expect(() => rateLimitMiddleware(event)).not.toThrow()
        }
        expect(mockH3.responseHeaders['X-RateLimit-Limit']).toBeUndefined()
      })
    })
  })

  // =========================================================================
  // Phase 2: Railway Zero-Downtime Health Check & Graceful Shutdown
  // =========================================================================
  describe('Phase 2: Railway Health Check & Graceful Shutdown (server/api/health.get.ts & graceful-shutdown.ts)', () => {
    it('returns HTTP 200 with status ok and db connected when MongoDB is ready (readyState === 1)', () => {
      vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(1)
      const res = healthCheckHandler({} as any)

      expect(res).toEqual(
        expect.objectContaining({
          status: 'ok',
          db: 'connected',
        })
      )
      expect(typeof res.uptime).toBe('number')
      expect(typeof res.timestamp).toBe('string')
    })

    it('throws HTTP 503 "Database unavailable" when MongoDB is disconnected/connecting (readyState !== 1)', () => {
      vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0) // 0 = disconnected
      expect(() => healthCheckHandler({} as any)).toThrowError('Database unavailable')

      vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(2) // 2 = connecting
      expect(() => healthCheckHandler({} as any)).toThrowError('Database unavailable')
    })

    it('declares Nitro graceful shutdown plugin with close hook handling', () => {
      const shutdownPluginPath = path.resolve(__dirname, '../../server/plugins/graceful-shutdown.ts')
      const content = fs.readFileSync(shutdownPluginPath, 'utf-8')

      expect(content).toContain("nitroApp.hooks.hook('close'")
      expect(content).toContain('mongoose.disconnect()')
      expect(content).toContain('SIGTERM')
      expect(content).toContain('SIGINT')
    })
  })

  // =========================================================================
  // Phase 3: Bokföringslagen 7-Year Retention & Scoped GDPR Anonymization
  // =========================================================================
  describe('Phase 3: Bokföringslagen 7-Year Accounting Retention & Scoped GDPR (server/models/Order.ts)', () => {
    it('declares statutory retention fields on OrderSchema with immutable guards and 7-year default', () => {
      const orderModelPath = path.resolve(__dirname, '../../server/models/Order.ts')
      const content = fs.readFileSync(orderModelPath, 'utf-8')

      expect(content).toContain('isStatutoryRecord')
      expect(content).toContain('retentionLockedUntil')
      expect(content).toContain('anonymizedAt')
      expect(content).toContain('7 * 365.25 * 24 * 60 * 60 * 1000')
      expect(content).toContain('immutable: true')
    })

    it('defines pre-deletion hooks blocking deleteOne, findOneAndDelete, and deleteMany for statutory records', () => {
      const orderModelPath = path.resolve(__dirname, '../../server/models/Order.ts')
      const content = fs.readFileSync(orderModelPath, 'utf-8')

      expect(content).toContain("OrderSchema.pre('deleteOne'")
      expect(content).toContain("OrderSchema.pre('findOneAndDelete'")
      expect(content).toContain("OrderSchema.pre('deleteMany'")
      expect(content).toContain('Bokföringslagen compliance: Statutory order records cannot be deleted within the 7-year retention period.')
    })

    describe('Scoped GDPR Anonymization API Handler (/api/admin/gdpr/anonymize.post.ts)', () => {
      beforeEach(() => {
        vi.spyOn(Order, 'updateMany').mockResolvedValue({
          acknowledged: true,
          matchedCount: 2,
          modifiedCount: 2,
          upsertedCount: 0,
          upsertedId: null,
        } as any)
      })

      it('rejects requests when confirmErasure is not true (400 Bad Request)', async () => {
        mockH3.body = { email: 'customer@example.com', confirmErasure: false }

        await expect(anonymizeHandler({} as any)).rejects.toThrowError(
          'Confirmation of erasure is required'
        )
      })

      it('rejects requests when neither email nor orderReference is provided (400 Bad Request)', async () => {
        mockH3.body = { confirmErasure: true }

        await expect(anonymizeHandler({} as any)).rejects.toThrowError(
          'At least one identifier (email or orderReference) is required'
        )
      })

      it('anonymizes customer PII via Order.updateMany while preserving statutory accounting records', async () => {
        mockH3.body = {
          email: 'john.doe@example.se',
          confirmErasure: true,
        }

        const res = await anonymizeHandler({} as any)

        expect(res.statusCode).toBe(200)
        expect(res.message).toBe('Customer PII anonymized while preserving 7-year statutory accounting records.')
        expect(Order.updateMany).toHaveBeenCalled()

        // Inspect update payload sent to MongoDB
        const updateCalls = vi.mocked(Order.updateMany).mock.calls
        expect(updateCalls.length).toBeGreaterThan(0)
        const updatePayload = updateCalls[0]?.[1] as any
        expect(updatePayload).toBeDefined()
        expect(updatePayload.$set['customer.fullName']).toBe('Anonymized Customer')
        expect(updatePayload.$set['customer.email']).toBe('anonymized@redacted.local')
        expect(updatePayload.$set['customer.phone']).toBe('')
        expect(updatePayload.$set.anonymizedAt).toBeInstanceOf(Date)
      })

      it('handles orderReference identifier accurately', async () => {
        mockH3.body = {
          orderReference: 'ORD-998877',
          confirmErasure: true,
        }

        const res = await anonymizeHandler({} as any)
        expect(res.statusCode).toBe(200)
        expect(Order.updateMany).toHaveBeenCalled()
      })
    })

    describe('Localization Parity for GDPR Operations (sv, en, ar)', () => {
      const svLocale = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../../i18n/locales/sv.json'), 'utf-8')
      )
      const enLocale = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../../i18n/locales/en.json'), 'utf-8')
      )
      const arLocale = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../../i18n/locales/ar.json'), 'utf-8')
      )

      it('contains synchronized admin.gdpr localization keys across all three languages', () => {
        expect(svLocale.admin.gdpr.anonymizeSuccess).toBeDefined()
        expect(enLocale.admin.gdpr.anonymizeSuccess).toBeDefined()
        expect(arLocale.admin.gdpr.anonymizeSuccess).toBeDefined()

        expect(svLocale.admin.gdpr.confirmRequired).toBeDefined()
        expect(enLocale.admin.gdpr.confirmRequired).toBeDefined()
        expect(arLocale.admin.gdpr.confirmRequired).toBeDefined()

        expect(svLocale.admin.gdpr.identifierRequired).toBeDefined()
        expect(enLocale.admin.gdpr.identifierRequired).toBeDefined()
        expect(arLocale.admin.gdpr.identifierRequired).toBeDefined()

        expect(svLocale.admin.gdpr.statutoryProtected).toBeDefined()
        expect(enLocale.admin.gdpr.statutoryProtected).toBeDefined()
        expect(arLocale.admin.gdpr.statutoryProtected).toBeDefined()
      })
    })
  })
})


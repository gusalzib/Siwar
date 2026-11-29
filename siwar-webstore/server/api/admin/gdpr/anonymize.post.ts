import { Order } from '~/server/models/Order'

export default defineEventHandler(async (event) => {
  const body = await readBody(event).catch(() => ({}))

  if (!body || body.confirmErasure !== true) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Confirmation of erasure is required',
    })
  }

  const email = typeof body.email === 'string' ? body.email.trim() : ''
  const orderReference =
    typeof body.orderReference === 'string' ? body.orderReference.trim() : ''

  if (!email && !orderReference) {
    throw createError({
      statusCode: 400,
      statusMessage: 'At least one identifier (email or orderReference) is required',
    })
  }

  const escapeRegex = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  const conditions: Record<string, any>[] = []
  if (email) {
    conditions.push({ 'customer.email': new RegExp(`^${escapeRegex(email)}$`, 'i') })
  }
  if (orderReference) {
    conditions.push({ orderReference: new RegExp(`^${escapeRegex(orderReference)}$`, 'i') })
  }

  const query = conditions.length === 1 ? conditions[0] : { $or: conditions }

  const now = new Date()

  // 1. Anonymize orders with customer delivery address (redact street, retain postalCode/city for tax jurisdiction audit)
  const resWithAddress = await Order.updateMany(
    { ...query, 'customer.address': { $exists: true, $ne: null } },
    {
      $set: {
        'customer.fullName': 'Anonymized Customer',
        'customer.email': 'anonymized@redacted.local',
        'customer.phone': '',
        'customer.address.street': '[REDACTED]',
        anonymizedAt: now,
      },
    }
  )

  // 2. Anonymize orders without customer address (e.g. pickup orders or null address)
  const resWithoutAddress = await Order.updateMany(
    {
      ...query,
      $or: [{ 'customer.address': null }, { 'customer.address': { $exists: false } }],
    },
    {
      $set: {
        'customer.fullName': 'Anonymized Customer',
        'customer.email': 'anonymized@redacted.local',
        'customer.phone': '',
        anonymizedAt: now,
      },
    }
  )

  const anonymizedCount =
    (resWithAddress.modifiedCount || 0) + (resWithoutAddress.modifiedCount || 0)

  return {
    statusCode: 200,
    anonymizedCount,
    message: 'Customer PII anonymized while preserving 7-year statutory accounting records.',
  }
})


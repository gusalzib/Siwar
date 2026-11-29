// server/models/Order.ts
import mongoose, { Schema, type Document, type Model } from 'mongoose'
import type { PaymentProviderType } from '~/types/payment'

export type OrderPaymentStatus =
  | 'PENDING'
  | 'AUTHORIZED'
  | 'PAID'
  | 'PARTIALLY_CAPTURED'
  | 'CAPTURED'
  | 'FAILED'
  | 'CANCELLED'
  | 'ABANDONED'


export type OrderFulfillmentStatus =
  | 'PENDING_PACKING'
  | 'PACKED'
  | 'DISPATCHED'
  | 'CANCELLED'

export type LineItemShortageStatus =
  | 'NONE'
  | 'REDUCED'
  | 'REMOVED'
  | 'SUBSTITUTED'

export type OrderLocale = 'ar' | 'sv' | 'en'

export interface IShortageAdjustment {
  timestamp: Date
  /**
   * We do not yet have different types of users; we only have one admin account. 
   * If the client decides to pay for the extra feature of having multiple account like staff/admin etc..
   * then we can implement the feature. So even though the performedBy attribute is here, it is not used for now. 
   * We can give the 'Admin' default value. 
   */
  performedBy?: string // Admin/staff user ID or identifier
  productId: mongoose.Types.ObjectId
  action: 'REDUCE_QUANTITY' | 'REMOVE_LINE' | 'SUBSTITUTE_ITEM'
  originalQuantity: number
  adjustedQuantity: number
  originalUnitPriceMinor: number
  originalSku?: string
  originalName?: { ar: string; sv: string; en: string }
  originalMomsRate?: 6 | 12 | 25
  originalGrossWeight?: number
  substitutedProductId?: mongoose.Types.ObjectId
  substitutedSku?: string
  substitutedUnitPriceMinor?: number
  note?: string
}
export interface IOrderItem {
  productId: mongoose.Types.ObjectId
  originalProductId?: mongoose.Types.ObjectId // Set when item has been substituted
  sku?: string
  imageUrl?: string
  name: {
    ar: string
    sv: string
    en: string
  }
  quantity: number
  fulfilledQuantity: number // Actually picked and packed quantity
  unitPriceMinor: number
  originalUnitPriceMinor?: number
  discount?: number
  momsRate: 6 | 12 | 25
  freeShipping?: boolean
  shortageStatus: LineItemShortageStatus
  isPacked?: boolean
  grossWeight?: number // Item gross weight in grams
}

export interface IOrderCustomer {
  fullName: string
  email: string
  phone: string
  fulfillmentMethod: 'DELIVERY' | 'PICKUP'
  address?: {
    street: string
    postalCode: string
    city: string
  } | null
}

export interface IOrderPricing {
  itemsTotalMinor: number
  shippingFeeMinor: number
  grandTotalMinor: number
  authorizedTotalMinor: number // Initial hold amount
  capturedTotalMinor?: number // Final settled total after packing
  releasedOrRefundedMinor?: number // Amount released (Stripe) or refunded (Swish)
  taxSplit: {
    totalMomsMinor: number
    moms6?: {
      netAmountMinor?: number
      momsAmountMinor: number
    }
    moms12: {
      netAmountMinor?: number
      momsAmountMinor: number
    }
    moms25: {
      netAmountMinor?: number
      momsAmountMinor: number
    }
  }
}

export interface IOrder extends Document {
  orderReference: string
  idempotencyKey: string
  paymentProvider: PaymentProviderType
  paymentId?: string
  paymentStatus: OrderPaymentStatus
  fulfillmentStatus: OrderFulfillmentStatus
  currency: 'SEK' | 'EUR' | 'USD'
  customerLocale?: OrderLocale
  customer: IOrderCustomer
  items: IOrderItem[]
  shortageAdjustments: IShortageAdjustment[]
  pricing: IOrderPricing
  inventoryDecremented: boolean
  confirmationEmailSent?: boolean
  cancellationEmailSent?: boolean
  trackingCode?: string
  carrier?: string
  shipmentId?: string
  parcel?: {
    weightKg: number
    lengthCm: number
    widthCm: number
    heightCm: number
    preset?: string
    contentsDescription?: string
  }
  authorizedAt?: Date
  paidAt?: Date
  packedAt?: Date
  dispatchedAt?: Date
  createdAt: Date
  updatedAt: Date
  cancelledAt?: Date
  // Bokföringslagen 7-Year Statutory Accounting Retention & GDPR Metadata
  isStatutoryRecord?: boolean
  retentionLockedUntil?: Date
  anonymizedAt?: Date | null
}

const OrderItemSchema = new Schema<IOrderItem>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    originalProductId: { type: Schema.Types.ObjectId, ref: 'Product' },
    sku: { type: String },
    imageUrl: { type: String },
    name: {
      ar: { type: String, required: true },
      sv: { type: String, required: true },
      en: { type: String, required: true },
    },
    quantity: { type: Number, required: true, min: 1 },
    fulfilledQuantity: { type: Number, required: true, min: 0 },
    unitPriceMinor: { type: Number, required: true, min: 0 },
    originalUnitPriceMinor: { type: Number },
    discount: { type: Number },
    momsRate: { type: Number, required: true, enum: [6, 12, 25] },
    freeShipping: { type: Boolean, default: false },
    shortageStatus: {
      type: String,
      enum: ['NONE', 'REDUCED', 'REMOVED', 'SUBSTITUTED'],
      default: 'NONE',
    },
    isPacked: { type: Boolean, default: false },
    grossWeight: { type: Number, default: 0 },
  },
  { _id: false }
)

const ShortageAdjustmentSchema = new Schema<IShortageAdjustment>(
  {
    timestamp: { type: Date, default: Date.now },
    performedBy: { type: String },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    action: {
      type: String,
      required: true,
      enum: ['REDUCE_QUANTITY', 'REMOVE_LINE', 'SUBSTITUTE_ITEM'],
    },
    originalQuantity: { type: Number, required: true },
    adjustedQuantity: { type: Number, required: true },
    originalUnitPriceMinor: { type: Number, required: true },
    originalSku: { type: String },
    originalName: {
      ar: { type: String },
      sv: { type: String },
      en: { type: String },
    },
    originalMomsRate: { type: Number, enum: [6, 12, 25] },
    originalGrossWeight: { type: Number },
    substitutedProductId: { type: Schema.Types.ObjectId, ref: 'Product' },
    substitutedSku: { type: String },
    substitutedUnitPriceMinor: { type: Number },
    note: { type: String },
  },
  { _id: false }
)

const OrderSchema = new Schema<IOrder>(
  {
    orderReference: { type: String, required: true, unique: true },
    idempotencyKey: { type: String, required: true, unique: true },
    customerLocale: {
      type: String,
      enum: ['ar', 'sv', 'en'],
      default: 'sv', // <--- Guarantees a fallback for older orders and avoids validation errors on .save()
    },
    paymentProvider: {
      type: String,
      required: true,
      enum: ['STRIPE', 'SWISH', 'KLARNA', 'MOLLIE'],
    },
    paymentId: { type: String, sparse: true, index: true },
    paymentStatus: {
      type: String,
      required: true,
      enum: [
        'PENDING',
        'AUTHORIZED',
        'PAID',
        'PARTIALLY_CAPTURED',
        'CAPTURED',
        'FAILED',
        'CANCELLED',
        'ABANDONED',
      ],
      default: 'PENDING',
      index: true,
    },
    fulfillmentStatus: {
      type: String,
      required: true,
      enum: ['PENDING_PACKING', 'PACKED', 'DISPATCHED', 'CANCELLED'],
      default: 'PENDING_PACKING',
      index: true,
    },
    currency: {
      type: String,
      required: true,
      enum: ['SEK', 'EUR', 'USD'],
    },
    customer: {
      fullName: { type: String, required: true },
      email: { type: String, required: true },
      phone: { type: String, required: true },
      fulfillmentMethod: {
        type: String,
        required: true,
        enum: ['DELIVERY', 'PICKUP'],
      },
      address: {
        street: { type: String },
        postalCode: { type: String },
        city: { type: String },
      },
    },
    items: { type: [OrderItemSchema], required: true },
    shortageAdjustments: { type: [ShortageAdjustmentSchema], default: [] },
    pricing: {
      itemsTotalMinor: { type: Number, required: true },
      shippingFeeMinor: { type: Number, required: true },
      grandTotalMinor: { type: Number, required: true },
      authorizedTotalMinor: { type: Number, required: true },
      capturedTotalMinor: { type: Number },
      releasedOrRefundedMinor: { type: Number, default: 0 },
      taxSplit: { type: Schema.Types.Mixed, required: true },
    },
    inventoryDecremented: { type: Boolean, default: false },
    confirmationEmailSent: { type: Boolean, default: false },
    cancellationEmailSent: { type: Boolean, default: false },
    trackingCode: { type: String },
    carrier: { type: String },
    shipmentId: { type: String },
    parcel: {
      weightKg: { type: Number },
      lengthCm: { type: Number },
      widthCm: { type: Number },
      heightCm: { type: Number },
      preset: { type: String },
      contentsDescription: { type: String },
    },
    authorizedAt: { type: Date },
    paidAt: { type: Date },
    packedAt: { type: Date },
    dispatchedAt: { type: Date },
    cancelledAt: { type: Date },
    // Bokföringslagen 7-Year Statutory Accounting Retention & GDPR Metadata
    isStatutoryRecord: {
      type: Boolean,
      default: true,
      immutable: true,
    },
    retentionLockedUntil: {
      type: Date,
      default: () => new Date(Date.now() + 7 * 365.25 * 24 * 60 * 60 * 1000),
      immutable: true,
    },
    anonymizedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
)

const BOKFORINGSLAGEN_ERROR =
  'Bokföringslagen compliance: Statutory order records cannot be deleted within the 7-year retention period.'

function isRetentionLocked(record: {
  isStatutoryRecord?: boolean
  retentionLockedUntil?: Date | null
}): boolean {
  if (
    record.isStatutoryRecord === false &&
    (!record.retentionLockedUntil || new Date(record.retentionLockedUntil) <= new Date())
  ) {
    return false
  }
  return true
}

// 1. Document middleware for deleteOne (e.g., orderDoc.deleteOne())
OrderSchema.pre('deleteOne', { document: true, query: false }, function () {
  if (isRetentionLocked(this)) {
    throw new Error(BOKFORINGSLAGEN_ERROR)
  }
})

// 2. Query middleware for deleteOne (e.g., Order.deleteOne({ ... }))
OrderSchema.pre('deleteOne', { document: false, query: true }, async function () {
  const filter = this.getFilter() || {}
  const doc = await this.model
    .findOne({
      ...filter,
      $or: [
        { isStatutoryRecord: { $ne: false } },
        { retentionLockedUntil: { $gt: new Date() } },
      ],
    })
    .select('_id isStatutoryRecord retentionLockedUntil')
    .lean()

  if (doc && isRetentionLocked(doc)) {
    throw new Error(BOKFORINGSLAGEN_ERROR)
  }
})

// 3. Query middleware for findOneAndDelete (e.g., Order.findOneAndDelete({ ... }))
OrderSchema.pre('findOneAndDelete', async function () {
  const filter = this.getFilter() || {}
  const doc = await this.model
    .findOne({
      ...filter,
      $or: [
        { isStatutoryRecord: { $ne: false } },
        { retentionLockedUntil: { $gt: new Date() } },
      ],
    })
    .select('_id isStatutoryRecord retentionLockedUntil')
    .lean()

  if (doc && isRetentionLocked(doc)) {
    throw new Error(BOKFORINGSLAGEN_ERROR)
  }
})

// 4. Query middleware for deleteMany (e.g., Order.deleteMany({ ... }))
OrderSchema.pre('deleteMany', async function () {
  const filter = this.getFilter() || {}
  const doc = await this.model
    .findOne({
      ...filter,
      $or: [
        { isStatutoryRecord: { $ne: false } },
        { retentionLockedUntil: { $gt: new Date() } },
      ],
    })
    .select('_id isStatutoryRecord retentionLockedUntil')
    .lean()

  if (doc && isRetentionLocked(doc)) {
    throw new Error(BOKFORINGSLAGEN_ERROR)
  }
})

export const Order = (mongoose.models.Order as Model<IOrder>) || mongoose.model<IOrder>('Order', OrderSchema)
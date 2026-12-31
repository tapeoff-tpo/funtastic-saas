import {
  pgTable,
  uuid,
  text,
  timestamp,
  pgEnum,
  varchar,
  jsonb,
  boolean,
  integer,
  bigint,
  numeric,
  customType,
  uniqueIndex,
  primaryKey,
  index,
  date,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type { PurchaseInspection } from '@/lib/purchasing/purchase-inspection'
import type { InspectionPackingPiece } from '@/lib/purchasing/china-outbound-auto-packing'
import type { ChinaInventoryPackingGroup } from '@/lib/purchasing/china-inventory-packing-group'
import type { QuarantinePartCertification } from '@/lib/purchasing/quarantine-types'

// ─── Phase 1: Marketplace Connections ───────────────────────────

export const connectionStatusEnum = pgEnum('connection_status', [
  'connected',
  'error',
  'expired',
  'disconnected',
])

export const authTypeEnum = pgEnum('auth_type', [
  'hmac',
  'oauth2',
  'api_key',
  'session',
])

export const marketplaceConnections = pgTable('marketplace_connections', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
  storeAlias: varchar('store_alias', { length: 100 }).notNull().default('default'),
  displayName: text('display_name').notNull(),
  authType: authTypeEnum('auth_type').notNull(),
  status: connectionStatusEnum('status').notNull().default('disconnected'),
  vaultSecretNames: jsonb('vault_secret_names').$type<string[]>().notNull(),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
  lastErrorMessage: text('last_error_message'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>(),
  isManual: boolean('is_manual').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
}, (table) => [
  uniqueIndex('marketplace_connections_user_market_alias').on(
    table.userId, table.marketplaceId, table.storeAlias
  ),
])

export const marketplaceBusinessSettings = pgTable('marketplace_business_settings', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  marketplaceId: varchar('marketplace_id', { length: 100 }).notNull(),
  systemMarketplaceName: varchar('system_marketplace_name', { length: 100 }).notNull().default(''),
  salesExportMarketplaceId: varchar('sales_export_marketplace_id', { length: 100 }).notNull().default(''),
  salesFeePercent: numeric('sales_fee_percent', { precision: 7, scale: 4 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('marketplace_business_settings_user_id_marketplace_id_key').on(table.userId, table.marketplaceId),
])

export const commonAuthProfiles = pgTable('common_auth_profiles', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  provider: varchar('provider', { length: 50 }).notNull().default('naver_email'),
  accountEmail: varchar('account_email', { length: 255 }).notNull(),
  vaultSecretNames: jsonb('vault_secret_names').$type<string[]>().notNull().default([]),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
}, (table) => [
  uniqueIndex('common_auth_profiles_user_provider_name').on(
    table.userId, table.provider, table.name,
  ),
  index('common_auth_profiles_user_provider').on(table.userId, table.provider),
])

// ─── Phase 2: Order Management ──────────────────────────────────

export const orderStatusEnum = pgEnum('order_status', [
  'new',
  'confirmed',
  'preparing',
  'ready',
  'shipped',
  'delivering',
  'delivered',
  'cancelled',
])

export const claimTypeEnum = pgEnum('claim_type', [
  'cancel',
  'return',
  'exchange',
])

export const claimStatusEnum = pgEnum('claim_status', [
  'requested',
  'processing',
  'completed',
  'rejected',
  'withdrawn',
])

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    /** 사용자에게 보이는 8자리 내부 주문번호 — 화면/엑셀에 노출. UUID 와 별개. */
    internalNo: varchar('internal_no', { length: 8 }).notNull(),
    userId: uuid('user_id').notNull(),
    connectionId: uuid('connection_id')
      .references(() => marketplaceConnections.id),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    marketplaceOrderId: varchar('marketplace_order_id', { length: 200 }).notNull(),
    status: orderStatusEnum('status').notNull().default('new'),
    previousStatus: orderStatusEnum('previous_status'),
    buyerName: varchar('buyer_name', { length: 200 }).notNull(),
    /** 구매자 전화번호1 — 일반전화/집전화 */
    buyerPhone: varchar('buyer_phone', { length: 50 }),
    /** 구매자 전화번호2 — 휴대폰 (기본 표기용, 우선순위 위) */
    buyerPhone2: varchar('buyer_phone2', { length: 50 }),
    recipientName: varchar('recipient_name', { length: 200 }).notNull(),
    /** 수령인 전화번호1 — 일반전화/집전화 */
    recipientPhone: varchar('recipient_phone', { length: 50 }),
    /** 수령인 전화번호2 — 휴대폰 (기본 표기용, 우선순위 위) */
    recipientPhone2: varchar('recipient_phone2', { length: 50 }),
    shippingAddress: jsonb('shipping_address').$type<{
      zipCode: string
      address1: string
      address2?: string
    }>(),
    orderedAt: timestamp('ordered_at', { withTimezone: true }).notNull(),
    totalAmount: numeric('total_amount', { precision: 12, scale: 2 }).notNull(),
    isHeld: boolean('is_held').notNull().default(false),
    holdReason: text('hold_reason'),
    heldAt: timestamp('held_at', { withTimezone: true }),
    /** 물류메세지 — 출고 담당자 참고용 (예: "경동택배 미발건", "출고 전 취소요청") */
    logisticsMessage: varchar('logistics_message', { length: 200 }),
    /** 배송메세지 — 구매자가 마켓에서 입력한 배송 요청사항 (쿠팡 parcelPrintMessage 등). migration 019. */
    deliveryMessage: varchar('delivery_message', { length: 500 }),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>(),
    marketplaceStatus: varchar('marketplace_status', { length: 100 }),
    marketplaceCollectionStatus: varchar('marketplace_collection_status', { length: 50 }),
    collectedAt: timestamp('collected_at', { withTimezone: true }),
    /** 배송구분 (prepaid/cod/free/unknown) — 마켓에서 수집 (Phase 8 / migration 011) */
    shippingType: varchar('shipping_type', { length: 50 }),
    /** 마켓에서 수집된 배송비 (KRW). NULL = 미수집/미존재. (Phase 8 / migration 011) */
    shippingFee: numeric('shipping_fee', { precision: 12, scale: 2 }),
    /** 복사된 주문 표시 — true 이면 unique 제약에서 제외됨 (migration 016) */
    isCopy: boolean('is_copy').notNull().default(false),
    /** 매핑 적용 시점 (apply-mappings API 실행 시각) — migration 020 */
    mappedAt: timestamp('mapped_at', { withTimezone: true }),
    /** 매핑을 적용한 사용자 ID — migration 020 */
    mappedByUserId: uuid('mapped_by_user_id'),
    /** 출고준비(preparing) 전환 시점 — migration 020 */
    preparingAt: timestamp('preparing_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('orders_marketplace_unique')
      .on(table.marketplaceId, table.marketplaceOrderId)
      .where(sql`${table.isCopy} = false`),
    index('orders_user_status').on(table.userId, table.status),
    index('orders_user_status_ordered_at').on(table.userId, table.status, table.orderedAt),
    index('orders_user_marketplace_ordered_at').on(table.userId, table.marketplaceId, table.orderedAt),
    index('orders_user_collected_at').on(table.userId, table.collectedAt),
    index('orders_ordered_at').on(table.orderedAt),
    uniqueIndex('orders_user_internal_no_unique').on(table.userId, table.internalNo),
  ],
)

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    marketplaceItemId: varchar('marketplace_item_id', { length: 200 }),
    productName: text('product_name').notNull(),
    optionText: text('option_text'),
    quantity: integer('quantity').notNull().default(1),
    unitPrice: numeric('unit_price', { precision: 12, scale: 2 }).notNull(),
    sku: varchar('sku', { length: 100 }),
    /** 매핑에서 가져온 멀티플라이어. 예: "A 2개입" 마켓 상품 매핑 시 2 */
    skuMultiplier: integer('sku_multiplier').notNull().default(1),
    fulfillmentCode: varchar('fulfillment_code', { length: 50 }).default('normal'),
    lockedSku: varchar('locked_sku', { length: 100 }),
    lockedProductName: text('locked_product_name'),
    lockedOptionName: text('locked_option_name'),
    lockedQuantity: integer('locked_quantity'),
    lockedMappingCodeId: uuid('locked_mapping_code_id'),
    lockedMappingCode: varchar('locked_mapping_code', { length: 100 }),
    lockedComponents: jsonb('locked_components').$type<import('@/lib/orders/locked-components').LockedComponentsSnapshot>(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedByUserId: uuid('locked_by_user_id'),
  },
  (table) => [
    index('order_items_order_id').on(table.orderId),
    index('order_items_sku').on(table.sku),
    index('order_items_marketplace_item_id').on(table.marketplaceItemId),
  ],
)

// Verified marketplace identifiers supplement, but never replace, collected item data.
export const orderItemSourceIdentifiers = pgTable('order_item_source_identifiers', {
  orderItemId: uuid('order_item_id').primaryKey().references(() => orderItems.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull(),
  marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
  marketplaceProductId: varchar('marketplace_product_id', { length: 100 }).notNull(),
  mappingCodeId: uuid('mapping_code_id').notNull(),
  componentSku: varchar('component_sku', { length: 100 }).notNull(),
  marketplaceOptionId: text('marketplace_option_id').notNull(),
  productName: text('product_name').notNull(),
  optionText: text('option_text'),
  sourceItemId: text('source_item_id').notNull(),
  sourceAccount: text('source_account').notNull(),
  evidenceHash: varchar('evidence_hash', { length: 64 }).notNull(),
  verifiedBy: uuid('verified_by').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [uniqueIndex('order_item_source_identifier_origin_unique').on(table.userId, table.marketplaceId, table.sourceAccount, table.sourceItemId)])

export const orderMemos = pgTable(
  'order_memos',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    content: text('content').notNull(),
    memoType: varchar('memo_type', { length: 50 }).notNull().default('general'),
    attachments: jsonb('attachments').$type<Array<{
      name: string
      type: string
      dataUrl: string
      size: number
    }>>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('order_memos_order_id_created').on(table.orderId, table.createdAt),
  ],
)

export const orderChangeLogs = pgTable(
  'order_change_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    actorId: uuid('actor_id'),
    action: varchar('action', { length: 80 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description'),
    before: jsonb('before').$type<Record<string, unknown>>(),
    after: jsonb('after').$type<Record<string, unknown>>(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('order_change_logs_order_created').on(table.orderId, table.createdAt),
    index('order_change_logs_user_created').on(table.userId, table.createdAt),
    index('order_change_logs_action_created').on(table.action, table.createdAt),
  ],
)

export const giftRules = pgTable(
  'gift_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    marketplaceId: varchar('marketplace_id', { length: 50 }),
    conditionType: varchar('condition_type', { length: 20 }).notNull(),
    minAmount: numeric('min_amount', { precision: 12, scale: 2 }),
    triggerSku: varchar('trigger_sku', { length: 100 }),
    conditions: jsonb('conditions').$type<Array<{ type: string; value: string }>>().notNull().default([]),
    giftSku: varchar('gift_sku', { length: 100 }).notNull(),
    giftQuantity: integer('gift_quantity').notNull().default(1),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('gift_rules_user_active').on(table.userId, table.isActive),
    index('gift_rules_user_marketplace').on(table.userId, table.marketplaceId),
  ],
)

export const claims = pgTable(
  'claims',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .references(() => orders.id),
    userId: uuid('user_id').notNull(),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    marketplaceClaimId: varchar('marketplace_claim_id', { length: 200 }).notNull(),
    claimType: claimTypeEnum('claim_type').notNull(),
    claimStatus: claimStatusEnum('claim_status').notNull().default('requested'),
    reason: text('reason'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('claims_marketplace_unique').on(
      table.marketplaceId,
      table.marketplaceClaimId,
    ),
    index('claims_order_id').on(table.orderId),
    index('claims_user_requested_at_idx').on(table.userId, table.requestedAt.desc()),
    index('claims_user_type_status_requested_at_idx').on(table.userId, table.claimType, table.claimStatus, table.requestedAt.desc()),
  ],
)

// ─── Phase 3: Shipping & Invoice Processing ────────────────────

export const uploadStatusEnum = pgEnum('upload_status', [
  'pending',
  'uploading',
  'uploaded',
  'failed',
  'confirmed',
])

export const shipmentGroupStatusEnum = pgEnum('shipment_group_status', [
  'suggested',
  'confirmed',
  'rejected',
  'shipped',
])

export const shipments = pgTable(
  'shipments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    userId: uuid('user_id').notNull(),
    trackingNumber: varchar('tracking_number', { length: 100 }).notNull(),
    normalizedTrackingNumber: varchar('normalized_tracking_number', { length: 100 }).notNull().$defaultFn(() => ''),
    carrierId: varchar('carrier_id', { length: 50 }).notNull(),
    carrierName: varchar('carrier_name', { length: 100 }).notNull(),
    uploadStatus: uploadStatusEnum('upload_status').notNull().default('pending'),
    marketplaceUploadError: text('marketplace_upload_error'),
    uploadAttempts: integer('upload_attempts').notNull().default(0),
    lastUploadAt: timestamp('last_upload_at', { withTimezone: true }),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('shipments_order_id').on(table.orderId),
    index('shipments_upload_status').on(table.uploadStatus),
    index('shipments_user_tracking_number_idx').on(table.userId, table.trackingNumber),
    index('shipments_user_normalized_tracking_number_idx').on(table.userId, table.normalizedTrackingNumber),
  ],
)

export const shipmentItems = pgTable('shipment_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  shipmentId: uuid('shipment_id')
    .notNull()
    .references(() => shipments.id, { onDelete: 'cascade' }),
  orderItemId: uuid('order_item_id')
    .notNull()
    .references(() => orderItems.id),
  quantity: integer('quantity').notNull().default(1),
})

export const actualShippingCosts = pgTable(
  'actual_shipping_costs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    carrierId: varchar('carrier_id', { length: 50 }).notNull(),
    trackingNumber: varchar('tracking_number', { length: 100 }).notNull(),
    normalizedTrackingNumber: varchar('normalized_tracking_number', { length: 100 }).notNull(),
    shipmentId: uuid('shipment_id').references(() => shipments.id, { onDelete: 'set null' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    orderNumber: varchar('order_number', { length: 200 }),
    acceptedAt: date('accepted_at'),
    deliveredAt: date('delivered_at'),
    actualFee: numeric('actual_fee', { precision: 12, scale: 2 }).notNull(),
    packageType: varchar('package_type', { length: 100 }),
    quantity: integer('quantity').notNull().default(1),
    paymentType: varchar('payment_type', { length: 100 }),
    shipmentType: varchar('shipment_type', { length: 100 }),
    sourceFileName: varchar('source_file_name', { length: 255 }),
    rowNumber: integer('row_number').notNull(),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    importedAt: timestamp('imported_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('actual_shipping_costs_user_carrier_tracking_unique').on(
      table.userId,
      table.carrierId,
      table.normalizedTrackingNumber,
    ),
    index('actual_shipping_costs_user_imported_idx').on(table.userId, table.importedAt),
    index('actual_shipping_costs_shipment_idx')
      .on(table.shipmentId)
      .where(sql`${table.shipmentId} IS NOT NULL`),
    index('actual_shipping_costs_order_idx')
      .on(table.orderId)
      .where(sql`${table.orderId} IS NOT NULL`),
  ],
)

export const boxCostRates = pgTable(
  'box_cost_rates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    packageName: varchar('package_name', { length: 100 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 12, scale: 2 }).notNull(),
    effectiveFrom: date('effective_from').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('box_cost_rates_user_package_effective_unique').on(
      table.userId,
      table.packageName,
      table.effectiveFrom,
    ),
    index('box_cost_rates_user_active_idx').on(table.userId, table.isActive),
  ],
)

export const analyticsPriceTableRows = pgTable(
  'analytics_price_table_rows',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    sourceFileName: varchar('source_file_name', { length: 255 }),
    sourceSheetName: varchar('source_sheet_name', { length: 100 }).notNull(),
    rowNumber: integer('row_number').notNull(),
    productCode: varchar('product_code', { length: 100 }),
    productName: text('product_name'),
    optionName: text('option_name'),
    registeredProductName: text('registered_product_name'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    importedAt: timestamp('imported_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('analytics_price_table_rows_user_imported_idx').on(table.userId, table.importedAt),
    index('analytics_price_table_rows_user_sheet_idx').on(table.userId, table.sourceSheetName),
    index('analytics_price_table_rows_user_sheet_active_idx')
      .on(table.userId, table.sourceSheetName)
      .where(sql`NOT (${table.rawData} ? '__priceTableArchive')`),
    index('analytics_price_table_rows_user_product_code_idx').on(table.userId, table.productCode),
  ],
)

export const analyticsChannelProductOverrides = pgTable(
  'analytics_channel_product_overrides',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    channelKey: varchar('channel_key', { length: 100 }).notNull(),
    channelName: varchar('channel_name', { length: 150 }).notNull(),
    channelProductId: varchar('channel_product_id', { length: 120 }).notNull(),
    sourceKey: varchar('source_key', { length: 140 }).notNull(),
    productName: text('product_name').notNull(),
    optionName: text('option_name'),
    components: jsonb('components').$type<Array<{ sku: string; quantity: number }>>().notNull().default([]),
    salePrice: numeric('sale_price', { precision: 12, scale: 2 }).notNull(),
    regularPrice: numeric('regular_price', { precision: 12, scale: 2 }),
    shippingFee: numeric('shipping_fee', { precision: 12, scale: 2 }).notNull().default('0'),
    commissionRate: numeric('commission_rate', { precision: 7, scale: 4 }).notNull(),
    registeredStock: integer('registered_stock').notNull().default(0),
    saleStatus: varchar('sale_status', { length: 50 }).notNull(),
    lastCheckedAt: date('last_checked_at').notNull(),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('analytics_channel_product_overrides_unique').on(
      table.userId,
      table.channelKey,
      table.channelProductId,
      table.sourceKey,
    ),
    index('analytics_channel_product_overrides_user_channel_idx').on(table.userId, table.channelKey),
  ],
)

export const analyticsMarketplaceProductChecks = pgTable(
  'analytics_marketplace_product_checks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    productCode: varchar('product_code', { length: 100 }).notNull(),
    marketplaceKey: varchar('marketplace_key', { length: 100 }).notNull(),
    marketplaceName: varchar('marketplace_name', { length: 150 }).notNull(),
    accountKey: varchar('account_key', { length: 150 }).notNull().default('default'),
    status: varchar('status', { length: 30 }).notNull(),
    marketplaceProductId: varchar('marketplace_product_id', { length: 300 }),
    marketplaceProductName: text('marketplace_product_name'),
    sellerUrl: text('seller_url'),
    source: varchar('source', { length: 30 }).notNull().default('browser_extension'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    checkedAt: timestamp('checked_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('analytics_marketplace_checks_unique').on(
      table.userId,
      table.productCode,
      table.marketplaceKey,
      table.accountKey,
    ),
    index('analytics_marketplace_checks_user_market_idx').on(table.userId, table.marketplaceKey),
    index('analytics_marketplace_checks_user_product_idx').on(table.userId, table.productCode),
  ],
)

export const shipmentGroups = pgTable('shipment_groups', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  groupKey: varchar('group_key', { length: 200 }).notNull(),
  status: shipmentGroupStatusEnum('status').notNull().default('suggested'),
  fulfillmentCode: varchar('fulfillment_code', { length: 50 }).notNull().default('normal'),
  maxPackQuantity: integer('max_pack_quantity').notNull().default(10),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
})

export const shipmentGroupOrders = pgTable('shipment_group_orders', {
  shipmentGroupId: uuid('shipment_group_id')
    .notNull()
    .references(() => shipmentGroups.id, { onDelete: 'cascade' }),
  orderId: uuid('order_id')
    .notNull()
    .references(() => orders.id),
}, (table) => [
  // Composite primary key via unique index
  uniqueIndex('shipment_group_orders_pk').on(table.shipmentGroupId, table.orderId),
])

export const excelImportTemplates = pgTable('excel_import_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  name: varchar('name', { length: 200 }).notNull(),
  mappings: jsonb('mappings').$type<Array<{
    field: string
    excelColumn: string
    fixedValue?: string
    extraColumns?: string[]
    joinSeparator?: string
  }>>().notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
})

export const carrierTemplates = pgTable('carrier_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  // 양식이 특정 택배사에 종속되지 않도록 nullable. 자유 양식은 NULL.
  carrierId: varchar('carrier_id', { length: 50 }),
  name: varchar('name', { length: 200 }).notNull(),
  columns: jsonb('columns').$type<Array<{
    header: string
    field: string
    width: number
    required: boolean
  }>>().notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
})

// ─── Phase 4: Inventory Management ─────────────────────────────

export const adjustmentReasonEnum = pgEnum('adjustment_reason', [
  'incoming',
  'defective',
  'physical_count',
  'return',
  'order_ship',
  'order_cancel',
  'other',
])

export const inventory = pgTable(
  'inventory',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    sku: varchar('sku', { length: 100 }).notNull(),
    productName: text('product_name').notNull(),
    warehouseZone: varchar('warehouse_zone', { length: 100 }),
    sectorCode: varchar('sector_code', { length: 100 }),
    optionName: varchar('option_name', { length: 200 }),
    packagingUnit: varchar('packaging_unit', { length: 200 }),
    totalStock: integer('total_stock').notNull().default(0),
    reservedStock: integer('reserved_stock').notNull().default(0),
    availableStock: integer('available_stock').notNull().default(0),
    defectiveStock: integer('defective_stock').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('inventory_user_sku_warehouse').on(table.userId, table.sku, table.warehouseZone, table.sectorCode),
    index('inventory_user_sku_idx').on(table.userId, table.sku),
    index('inventory_user_id').on(table.userId),
  ],
)

export const inventoryHistory = pgTable(
  'inventory_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inventoryId: uuid('inventory_id')
      .notNull()
      .references(() => inventory.id),
    userId: uuid('user_id').notNull(),
    adjustmentReason: adjustmentReasonEnum('adjustment_reason').notNull(),
    delta: integer('delta').notNull(),
    previousTotal: integer('previous_total').notNull(),
    newTotal: integer('new_total').notNull(),
    note: text('note'),
    orderId: uuid('order_id').references(() => orders.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('inventory_history_inventory_id').on(table.inventoryId),
    index('inventory_history_order_id').on(table.orderId),
  ],
)

// Purchase workflow: Ecount Excel import -> purchase plan -> buying -> China warehouse arrival.
export const purchaseRequestStatusEnum = pgEnum('purchase_request_status', [
  'requested',
  'purchased',
  'purchase_completed',
  'inspecting',
  'china_arrived',
  'outbound_requested',
  'completed',
])

export const purchaseRequestBatches = pgTable(
  'purchase_request_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    sourceFileName: varchar('source_file_name', { length: 255 }).notNull(),
    sourceSheetName: varchar('source_sheet_name', { length: 100 }).notNull().default('발주등록'),
    totalRows: integer('total_rows').notNull().default(0),
    importedRows: integer('imported_rows').notNull().default(0),
    skippedRows: integer('skipped_rows').notNull().default(0),
    uploadedByUserId: uuid('uploaded_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('purchase_request_batches_user_created').on(table.userId, table.createdAt),
  ],
)

export const purchaseBudgetComparisons = pgTable(
  'purchase_budget_comparisons',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('purchase_budget_comparisons_user_created').on(table.userId, table.createdAt),
  ],
)

export const purchaseRequestItems = pgTable(
  'purchase_request_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    batchId: uuid('batch_id')
      .references(() => purchaseRequestBatches.id, { onDelete: 'set null' }),
    rowNumber: integer('row_number').notNull(),
    status: purchaseRequestStatusEnum('status').notNull().default('requested'),

    requestDate: date('request_date'),
    sequence: integer('sequence'),
    managerCode: varchar('manager_code', { length: 50 }),
    inboundWarehouseCode: varchar('inbound_warehouse_code', { length: 50 }),
    tradeType: varchar('trade_type', { length: 50 }),
    currency: varchar('currency', { length: 20 }),
    exchangeRate: numeric('exchange_rate', { precision: 12, scale: 4 }),
    dueDate: date('due_date'),
    requester: varchar('requester', { length: 100 }),
    extraBudgetYn: varchar('extra_budget_yn', { length: 10 }),

    memo: text('memo'),
    sku: varchar('sku', { length: 100 }).notNull(),
    productName: text('product_name').notNull(),
    optionName: varchar('option_name', { length: 200 }),
    requestedQuantity: integer('requested_quantity').notNull().default(0),
    chinaArrivalRequestDate: date('china_arrival_request_date'),
    packageSetQuantity: integer('package_set_quantity'),
    actualPurchaseQuantity: integer('actual_purchase_quantity'),
    purchaseManagementCode: varchar('purchase_management_code', { length: 100 }),
    purchaseMemo: text('purchase_memo'),
    prepackRequired: varchar('prepack_required', { length: 20 }),
    barcodeName: text('barcode_name'),
    barcodeNo: varchar('barcode_no', { length: 100 }),
    stockMemo: text('stock_memo'),
    unitPriceCny: numeric('unit_price_cny', { precision: 12, scale: 2 }),
    totalPriceCny: numeric('total_price_cny', { precision: 14, scale: 2 }),
    totalPriceKrw: numeric('total_price_krw', { precision: 14, scale: 2 }),
    shippingFeeCny: numeric('shipping_fee_cny', { precision: 12, scale: 2 }),
    productionProcess: text('production_process'),
    purchaseNote: text('purchase_note'),
    packageRequiredCode: varchar('package_required_code', { length: 50 }),
    packageRequired: varchar('package_required', { length: 50 }),
    koreanManualRequiredCode: varchar('korean_manual_required_code', { length: 50 }),
    koreanManualRequired: varchar('korean_manual_required', { length: 50 }),
    sourceCurrentState: varchar('source_current_state', { length: 100 }),
    improvementFeedbackDate: date('improvement_feedback_date'),
    expectedArrivalDate: date('expected_arrival_date'),
    productType: varchar('product_type', { length: 100 }),
    buyerName: varchar('buyer_name', { length: 100 }),
    buyerCode: varchar('buyer_code', { length: 50 }),

    supplierOrderNumber: varchar('supplier_order_number', { length: 100 }),
    trackingNumber: varchar('tracking_number', { length: 100 }),
    purchaseInspection: jsonb('purchase_inspection').$type<PurchaseInspection>(),
    outboundExpectedDate: date('outbound_expected_date'),
    purchaseMethod: varchar('purchase_method', { length: 100 }),
    purchaseConfirmed: boolean('purchase_confirmed').notNull().default(false),
    paymentStatus: varchar('payment_status', { length: 30 }).notNull().default('pending'),
    paymentPaidAt: timestamp('payment_paid_at', { withTimezone: true }),
    bulkPaymentPending: boolean('bulk_payment_pending').notNull().default(false),
    bulkPaymentDueDate: date('bulk_payment_due_date'),
    bulkPaymentDepositCny: numeric('bulk_payment_deposit_cny', { precision: 16, scale: 2 }).notNull().default('0'),
    bulkPaymentDepositKrw: numeric('bulk_payment_deposit_krw', { precision: 16, scale: 2 }).notNull().default('0'),
    bulkPaymentDepositPaidAt: date('bulk_payment_deposit_paid_at'),
    bulkPaymentDepositMemo: text('bulk_payment_deposit_memo'),
    costExchangeRateKrw: numeric('cost_exchange_rate_krw', { precision: 12, scale: 4 }),
    costExchangeRateDate: date('cost_exchange_rate_date'),
    chinaReceivedQuantity: integer('china_received_quantity'),
    chinaReceivedAt: timestamp('china_received_at', { withTimezone: true }),
    delayReason: varchar('delay_reason', { length: 50 }),
    delayNote: text('delay_note'),
    delayRecordedAt: timestamp('delay_recorded_at', { withTimezone: true }),

    recommendationBasis: varchar('recommendation_basis', { length: 50 }),
    salesAverageWindowDays: integer('sales_average_window_days'),
    manualAverageSales: numeric('manual_average_sales', { precision: 12, scale: 2 }),
    isSeasonal: boolean('is_seasonal').notNull().default(false),
    isNewProduct: boolean('is_new_product').notNull().default(false),
    isSalesSurging: boolean('is_sales_surging').notNull().default(false),

    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Needed by the workspace-scoped foreign key from the opt-in SaaS China
    // purchase lot. `id` remains the primary key; this adds the composite
    // candidate key required to prove both row and workspace ownership.
    uniqueIndex('purchase_request_items_id_user').on(table.id, table.userId),
    index('purchase_request_items_user_status').on(table.userId, table.status),
    index('purchase_request_items_user_payment_status').on(table.userId, table.paymentStatus),
    index('purchase_request_items_user_sku').on(table.userId, table.sku),
    index('purchase_request_items_batch').on(table.batchId),
    index('purchase_request_items_user_management_code_sku').on(
      table.userId,
      table.purchaseManagementCode,
      table.sku,
    ),
  ],
)

export const purchase1688History = pgTable(
  'purchase_1688_history',
  {
    userId: uuid('user_id').notNull(),
    sku: varchar('sku', { length: 100 }).notNull(),
    orderNumber: varchar('order_number', { length: 40 }).notNull(),
    purchaseDate: date('purchase_date'),
    optionName: varchar('option_name', { length: 200 }),
    quantity: integer('quantity'),
    unitPriceCny: numeric('unit_price_cny', { precision: 12, scale: 2 }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.sku, table.orderNumber] })],
)

export const purchaseFundEntries = pgTable(
  'purchase_fund_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    entryType: varchar('entry_type', { length: 30 }).notNull(),
    occurredOn: date('occurred_on').notNull(),
    amountKrw: numeric('amount_krw', { precision: 16, scale: 2 }).notNull().default('0'),
    amountCny: numeric('amount_cny', { precision: 16, scale: 2 }),
    memo: text('memo'),
    sourceKey: varchar('source_key', { length: 255 }),
    supplierOrderNumber: varchar('supplier_order_number', { length: 100 }),
    sourcePurchaseItemId: uuid('source_purchase_item_id')
      .references(() => purchaseRequestItems.id, { onDelete: 'set null' }),
    missingCostCount: integer('missing_cost_count').notNull().default(0),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('purchase_fund_entries_user_source_key').on(table.userId, table.sourceKey),
    index('purchase_fund_entries_user_occurred_on').on(table.userId, table.occurredOn),
  ],
)

export const chinaFundStatementEntries = pgTable(
  'china_fund_statement_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    importBatchId: uuid('import_batch_id').notNull(),
    occurredOn: date('occurred_on').notNull(),
    sequence: integer('sequence').notNull(),
    direction: varchar('direction', { length: 30 }).notNull(),
    signedAmountCny: numeric('signed_amount_cny', { precision: 16, scale: 2 }).notNull(),
    balanceAfterCny: numeric('balance_after_cny', { precision: 16, scale: 2 }).notNull(),
    sourceKey: varchar('source_key', { length: 255 }).notNull(),
    sourceLabel: text('source_label'),
    memo: text('memo'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('china_fund_statement_entries_user_active_source_key')
      .on(table.userId, table.sourceKey)
      .where(sql`${table.voidedAt} IS NULL`),
    index('china_fund_statement_entries_user_date_created_sequence').on(
      table.userId,
      table.occurredOn,
      table.createdAt,
      table.sequence,
    ),
  ],
)

export const chinaWarehouseInventory = pgTable(
  'china_warehouse_inventory',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    sku: varchar('sku', { length: 100 }).notNull(),
    productName: text('product_name').notNull(),
    optionKey: varchar('option_key', { length: 200 }).notNull().default(''),
    optionName: varchar('option_name', { length: 200 }),
    warehouseQuantities: jsonb('warehouse_quantities').$type<Record<string, number>>().notNull().default({}),
    totalQuantity: integer('total_quantity').notNull().default(0),
    availableQuantity: integer('available_quantity').notNull().default(0),
    lastArrivedAt: timestamp('last_arrived_at', { withTimezone: true }),
    lastOutboundRequestedAt: timestamp('last_outbound_requested_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('china_warehouse_inventory_user_sku_option').on(table.userId, table.sku, table.optionKey),
    index('china_warehouse_inventory_user_sku').on(table.userId, table.sku),
  ],
)

export const chinaWarehouseInventoryMovements = pgTable(
  'china_warehouse_inventory_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inventoryId: uuid('inventory_id')
      .notNull()
      .references(() => chinaWarehouseInventory.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    purchaseRequestItemId: uuid('purchase_request_item_id')
      .notNull()
      .references(() => purchaseRequestItems.id, { onDelete: 'cascade' }),
    movementType: varchar('movement_type', { length: 50 }).notNull(),
    delta: integer('delta').notNull(),
    quantityBefore: integer('quantity_before').notNull(),
    quantityAfter: integer('quantity_after').notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('china_warehouse_movements_item_type').on(table.purchaseRequestItemId, table.movementType),
    index('china_warehouse_movements_inventory_created').on(table.inventoryId, table.createdAt),
    index('china_warehouse_movements_user_created').on(table.userId, table.createdAt),
  ],
)

// Isolated SaaS China inventory and outbound workflow.
// These tables deliberately do not reference the Ecount/raw-data purchase or
// China warehouse tables so the SaaS workflow can be developed in parallel.
export const saasChinaInventory = pgTable(
  'saas_china_inventory',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    warehouseCode: varchar('warehouse_code', { length: 100 }).notNull().default('default'),
    sku: varchar('sku', { length: 100 }).notNull(),
    productName: text('product_name').notNull(),
    // Kept from the inventory-status source report so exported snapshots can
    // retain the Ecount item classification (for example [상품]).
    itemCategory: varchar('item_category', { length: 100 }),
    optionKey: varchar('option_key', { length: 200 }).notNull().default(''),
    optionName: varchar('option_name', { length: 200 }),
    totalBoxCount: integer('total_box_count'),
    packagingGroup: jsonb('packaging_group').$type<ChinaInventoryPackingGroup>(),
    packagingReferenceQuantity: integer('packaging_reference_quantity'),
    lengthCm: numeric('length_cm', { precision: 18, scale: 6 }),
    widthCm: numeric('width_cm', { precision: 18, scale: 6 }),
    heightCm: numeric('height_cm', { precision: 18, scale: 6 }),
    grossWeightKg: numeric('gross_weight_kg', { precision: 18, scale: 6 }),
    manualCbm: numeric('manual_cbm', { precision: 18, scale: 6 }),
    onHandQuantity: integer('on_hand_quantity').notNull().default(0),
    reservedQuantity: integer('reserved_quantity').notNull().default(0),
    availableQuantity: integer('available_quantity').notNull().default(0),
    lastReceivedAt: timestamp('last_received_at', { withTimezone: true }),
    lastOutboundAt: timestamp('last_outbound_at', { withTimezone: true }),
    // An inventory-status report is an authoritative list for the default
    // China warehouse. Rows omitted from that report are retained for audit
    // and relationship integrity, but no longer appear in the active list.
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Allows children to prove the inventory row belongs to their workspace.
    uniqueIndex('saas_china_inventory_id_user').on(table.id, table.userId),
    // A full Excel replacement retires the former active snapshot and creates
    // a new row for every workbook identity. Keep historical rows available
    // to their outbound/purchase records while enforcing one current row.
    uniqueIndex('saas_china_inventory_user_warehouse_sku_option_active').on(
      table.userId,
      table.warehouseCode,
      table.sku,
      table.optionKey,
    ).where(sql`${table.archivedAt} IS NULL`),
    index('saas_china_inventory_user_sku').on(table.userId, table.sku),
    index('saas_china_inventory_user_warehouse_available').on(
      table.userId,
      table.warehouseCode,
      table.sku,
    ).where(sql`${table.availableQuantity} > 0`),
    index('saas_china_inventory_user_active').on(table.userId).where(sql`${table.archivedAt} IS NULL`),
    check('saas_china_inventory_on_hand_nonnegative', sql`${table.onHandQuantity} >= 0`),
    check('saas_china_inventory_reserved_nonnegative', sql`${table.reservedQuantity} >= 0`),
    check('saas_china_inventory_available_nonnegative', sql`${table.availableQuantity} >= 0`),
    check(
      'saas_china_inventory_available_matches_balance',
      sql`${table.availableQuantity} = ${table.onHandQuantity} - ${table.reservedQuantity}`,
    ),
  ],
)

// User-managed list of outbound warehouse names. It remains isolated from
// the replaceable Ecount/raw-data China warehouse tables, while letting an
// operator prepare a new warehouse name before its first SaaS stock row exists.
export const saasChinaOutboundWarehouses = pgTable(
  'saas_china_outbound_warehouses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    warehouseCode: varchar('warehouse_code', { length: 100 }).notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('saas_china_outbound_warehouses_user_code').on(
      table.userId,
      table.warehouseCode,
    ),
    uniqueIndex('saas_china_outbound_warehouses_user_default')
      .on(table.userId)
      .where(sql`${table.isDefault}`),
    index('saas_china_outbound_warehouses_user_updated').on(table.userId, table.updatedAt),
  ],
)

export const saasChinaInventoryMovements = pgTable(
  'saas_china_inventory_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inventoryId: uuid('inventory_id').notNull(),
    userId: uuid('user_id').notNull(),
    movementType: varchar('movement_type', { length: 40 }).notNull(),
    onHandDelta: integer('on_hand_delta').notNull().default(0),
    reservedDelta: integer('reserved_delta').notNull().default(0),
    onHandBefore: integer('on_hand_before').notNull(),
    reservedBefore: integer('reserved_before').notNull(),
    onHandAfter: integer('on_hand_after').notNull(),
    reservedAfter: integer('reserved_after').notNull(),
    sourceKey: varchar('source_key', { length: 255 }),
    note: text('note'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'saas_china_inventory_movements_inventory_workspace_fkey',
      columns: [table.inventoryId, table.userId],
      foreignColumns: [saasChinaInventory.id, saasChinaInventory.userId],
    }).onDelete('restrict'),
    uniqueIndex('saas_china_inventory_movements_user_source_key').on(
      table.userId,
      table.sourceKey,
    ),
    index('saas_china_inventory_movements_inventory_occurred').on(
      table.inventoryId,
      table.occurredAt,
    ),
    index('saas_china_inventory_movements_user_occurred').on(table.userId, table.occurredAt),
    check(
      'saas_china_inventory_movements_type_check',
      sql`${table.movementType} IN (
        'opening_balance',
        'arrival',
        'manual_adjustment',
        'shipment_reservation',
        'shipment_release',
        'shipment_dispatch'
      )`,
    ),
    check(
      'saas_china_inventory_movements_has_delta',
      sql`${table.onHandDelta} <> 0 OR ${table.reservedDelta} <> 0`,
    ),
    check(
      'saas_china_inventory_movements_balances_nonnegative',
      sql`${table.onHandBefore} >= 0
        AND ${table.reservedBefore} >= 0
        AND ${table.onHandAfter} >= 0
        AND ${table.reservedAfter} >= 0`,
    ),
    check(
      'saas_china_inventory_movements_on_hand_balance',
      sql`${table.onHandAfter} = ${table.onHandBefore} + ${table.onHandDelta}`,
    ),
    check(
      'saas_china_inventory_movements_reserved_balance',
      sql`${table.reservedAfter} = ${table.reservedBefore} + ${table.reservedDelta}`,
    ),
    check(
      'saas_china_inventory_movements_reserved_within_on_hand',
      sql`${table.reservedBefore} <= ${table.onHandBefore}
        AND ${table.reservedAfter} <= ${table.onHandAfter}`,
    ),
  ],
)

export const chinaOutboundShipments = pgTable(
  'china_outbound_shipments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    // A user-facing label such as "2026-09-21 출고". The immutable,
    // workspace-unique shipmentNo remains the operational identifier.
    displayName: varchar('display_name', { length: 200 }),
    shipmentNo: varchar('shipment_no', { length: 100 }).notNull(),
    status: varchar('status', { length: 30 }).notNull().default('draft'),
    originWarehouseCode: varchar('origin_warehouse_code', { length: 100 }).notNull().default('default'),
    destinationName: text('destination_name'),
    destinationAddress: text('destination_address'),
    forwarderName: varchar('forwarder_name', { length: 200 }),
    externalReference: varchar('external_reference', { length: 200 }),
    plannedOutboundDate: date('planned_outbound_date'),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    memo: text('memo'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Allows children to prove they belong to the same workspace as a shipment.
    uniqueIndex('china_outbound_shipments_id_user').on(table.id, table.userId),
    uniqueIndex('china_outbound_shipments_user_shipment_no').on(table.userId, table.shipmentNo),
    index('china_outbound_shipments_user_status_created').on(
      table.userId,
      table.status,
      table.createdAt,
    ),
    index('china_outbound_shipments_user_planned_outbound').on(
      table.userId,
      table.plannedOutboundDate,
    ),
    check(
      'china_outbound_shipments_status_check',
      sql`${table.status} IN ('draft', 'packing', 'ready', 'dispatched', 'cancelled')`,
    ),
  ],
)

// A shipment line is the inventory reservation created when a user selects a
// SaaS China stock row for outbound work. Box items allocate that reservation.
export const chinaOutboundShipmentItems = pgTable(
  'china_outbound_shipment_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    shipmentId: uuid('shipment_id').notNull(),
    inventoryId: uuid('inventory_id').notNull(),
    userId: uuid('user_id').notNull(),
    sku: varchar('sku', { length: 100 }).notNull(),
    productName: text('product_name').notNull(),
    itemCategory: varchar('item_category', { length: 100 }),
    chineseProductName: text('chinese_product_name'),
    optionKey: varchar('option_key', { length: 200 }).notNull().default(''),
    optionName: varchar('option_name', { length: 200 }),
    // Preserve the warehouse name selected when this reservation was made.
    // Current inventory warehouses may later be renamed without rewriting
    // historical outbound documents.
    originWarehouseCode: varchar('origin_warehouse_code', { length: 100 }).notNull().default('default'),
    reservedQuantity: integer('reserved_quantity').notNull(),
    packedQuantity: integer('packed_quantity').notNull().default(0),
    dispatchedQuantity: integer('dispatched_quantity').notNull().default(0),
    boxSplitStatus: varchar('box_split_status', { length: 20 }),
    sortOrder: integer('sort_order').notNull().default(0),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'china_outbound_shipment_items_shipment_workspace_fkey',
      columns: [table.shipmentId, table.userId],
      foreignColumns: [chinaOutboundShipments.id, chinaOutboundShipments.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'china_outbound_shipment_items_inventory_workspace_fkey',
      columns: [table.inventoryId, table.userId],
      foreignColumns: [saasChinaInventory.id, saasChinaInventory.userId],
    }).onDelete('restrict'),
    uniqueIndex('china_outbound_shipment_items_id_shipment_user').on(
      table.id,
      table.shipmentId,
      table.userId,
    ),
    uniqueIndex('china_outbound_shipment_items_shipment_inventory').on(
      table.shipmentId,
      table.inventoryId,
    ),
    index('china_outbound_shipment_items_inventory').on(table.inventoryId),
    index('china_outbound_shipment_items_user_inventory').on(table.userId, table.inventoryId),
    index('china_outbound_shipment_items_shipment_sort').on(table.shipmentId, table.sortOrder),
    check('china_outbound_shipment_items_reserved_positive', sql`${table.reservedQuantity} > 0`),
    check(
      'china_outbound_shipment_items_packed_within_reserved',
      sql`${table.packedQuantity} >= 0 AND ${table.packedQuantity} <= ${table.reservedQuantity}`,
    ),
    check(
      'china_outbound_shipment_items_dispatched_within_packed',
      sql`${table.dispatchedQuantity} >= 0 AND ${table.dispatchedQuantity} <= ${table.packedQuantity}`,
    ),
    check(
      'china_outbound_shipment_items_box_split_status',
      sql`${table.boxSplitStatus} IS NULL OR ${table.boxSplitStatus} IN ('in_progress', 'completed')`,
    ),
    check('china_outbound_shipment_items_sort_nonnegative', sql`${table.sortOrder} >= 0`),
  ],
)

// An opt-in purchase row can contribute a lot to an aggregate SaaS China
// inventory SKU/option. These quantities keep the origin traceable even
// though the inventory screen itself remains aggregated by SKU/option.
export const saasChinaPurchaseLinks = pgTable(
  'saas_china_purchase_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    inventoryId: uuid('inventory_id').notNull(),
    purchaseRequestItemId: uuid('purchase_request_item_id').notNull(),
    receivedQuantity: integer('received_quantity').notNull().default(0),
    reservedQuantity: integer('reserved_quantity').notNull().default(0),
    dispatchedQuantity: integer('dispatched_quantity').notNull().default(0),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('saas_china_purchase_links_id_user').on(table.id, table.userId),
    foreignKey({
      name: 'saas_china_purchase_links_inventory_workspace_fkey',
      columns: [table.inventoryId, table.userId],
      foreignColumns: [saasChinaInventory.id, saasChinaInventory.userId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'saas_china_purchase_links_purchase_item_workspace_fkey',
      columns: [table.purchaseRequestItemId, table.userId],
      foreignColumns: [purchaseRequestItems.id, purchaseRequestItems.userId],
    }).onDelete('restrict'),
    uniqueIndex('saas_china_purchase_links_user_purchase_item').on(
      table.userId,
      table.purchaseRequestItemId,
    ),
    index('saas_china_purchase_links_user_inventory_created').on(
      table.userId,
      table.inventoryId,
      table.createdAt,
      table.id,
    ),
    check('saas_china_purchase_links_received_nonnegative', sql`${table.receivedQuantity} >= 0`),
    check('saas_china_purchase_links_reserved_nonnegative', sql`${table.reservedQuantity} >= 0`),
    check('saas_china_purchase_links_dispatched_nonnegative', sql`${table.dispatchedQuantity} >= 0`),
    check(
      'saas_china_purchase_links_allocation_within_received',
      sql`${table.reservedQuantity} + ${table.dispatchedQuantity} <= ${table.receivedQuantity}`,
    ),
  ],
)

// Allocation rows provide a durable audit trail from a shipment line back to
// the opt-in purchase lots it reserved. Manual/opening stock remains valid and
// simply has no allocation row here.
export const saasChinaShipmentPurchaseAllocations = pgTable(
  'saas_china_shipment_purchase_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    shipmentId: uuid('shipment_id').notNull(),
    shipmentItemId: uuid('shipment_item_id').notNull(),
    purchaseLinkId: uuid('purchase_link_id').notNull(),
    reservedQuantity: integer('reserved_quantity').notNull(),
    dispatchedQuantity: integer('dispatched_quantity').notNull().default(0),
    releasedQuantity: integer('released_quantity').notNull().default(0),
    inspectionBoxes: jsonb('inspection_boxes').$type<InspectionPackingPiece[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'saas_china_shipment_purchase_allocations_shipment_workspace_fkey',
      columns: [table.shipmentId, table.userId],
      foreignColumns: [chinaOutboundShipments.id, chinaOutboundShipments.userId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'saas_china_shipment_purchase_allocations_shipment_item_workspace_fkey',
      columns: [table.shipmentItemId, table.shipmentId, table.userId],
      foreignColumns: [
        chinaOutboundShipmentItems.id,
        chinaOutboundShipmentItems.shipmentId,
        chinaOutboundShipmentItems.userId,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'saas_china_shipment_purchase_allocations_purchase_link_workspace_fkey',
      columns: [table.purchaseLinkId, table.userId],
      foreignColumns: [saasChinaPurchaseLinks.id, saasChinaPurchaseLinks.userId],
    }).onDelete('restrict'),
    uniqueIndex('saas_china_shipment_purchase_allocations_item_link').on(
      table.shipmentItemId,
      table.purchaseLinkId,
    ),
    index('saas_china_shipment_purchase_allocations_user_shipment').on(
      table.userId,
      table.shipmentId,
    ),
    index('saas_china_shipment_purchase_allocations_purchase_link').on(table.purchaseLinkId),
    check('saas_china_shipment_purchase_allocations_reserved_positive', sql`${table.reservedQuantity} > 0`),
    check('saas_china_shipment_purchase_allocations_dispatched_nonnegative', sql`${table.dispatchedQuantity} >= 0`),
    check('saas_china_shipment_purchase_allocations_released_nonnegative', sql`${table.releasedQuantity} >= 0`),
    check(
      'saas_china_shipment_purchase_allocations_resolved_within_reserved',
      sql`${table.dispatchedQuantity} + ${table.releasedQuantity} <= ${table.reservedQuantity}`,
    ),
  ],
)

export const chinaOutboundPallets = pgTable(
  'china_outbound_pallets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    shipmentId: uuid('shipment_id').notNull(),
    userId: uuid('user_id').notNull(),
    palletNo: varchar('pallet_no', { length: 100 }).notNull(),
    labelCode: varchar('label_code', { length: 200 }),
    completionStatus: varchar('completion_status', { length: 20 }),
    sortOrder: integer('sort_order').notNull().default(0),
    grossWeightKg: numeric('gross_weight_kg', { precision: 12, scale: 3 }),
    manualCbm: numeric('manual_cbm', { precision: 18, scale: 6 }),
    tareWeightKg: numeric('tare_weight_kg', { precision: 12, scale: 3 }).default('5'),
    lengthCm: numeric('length_cm', { precision: 12, scale: 2 }),
    widthCm: numeric('width_cm', { precision: 12, scale: 2 }),
    heightCm: numeric('height_cm', { precision: 12, scale: 2 }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'china_outbound_pallets_shipment_workspace_fkey',
      columns: [table.shipmentId, table.userId],
      foreignColumns: [chinaOutboundShipments.id, chinaOutboundShipments.userId],
    }).onDelete('cascade'),
    uniqueIndex('china_outbound_pallets_id_shipment_user').on(
      table.id,
      table.shipmentId,
      table.userId,
    ),
    uniqueIndex('china_outbound_pallets_shipment_pallet_no').on(table.shipmentId, table.palletNo),
    index('china_outbound_pallets_shipment_sort').on(table.shipmentId, table.sortOrder),
    index('china_outbound_pallets_user_shipment').on(table.userId, table.shipmentId),
    check('china_outbound_pallets_sort_nonnegative', sql`${table.sortOrder} >= 0`),
    check('china_outbound_pallets_completion_status', sql`${table.completionStatus} IS NULL OR ${table.completionStatus} IN ('in_progress', 'completed')`),
    check('china_outbound_pallets_tare_nonnegative', sql`${table.tareWeightKg} IS NULL OR ${table.tareWeightKg} >= 0`),
    check(
      'china_outbound_pallets_measurements_nonnegative',
      sql`(${table.grossWeightKg} IS NULL OR ${table.grossWeightKg} >= 0)
        AND (${table.lengthCm} IS NULL OR ${table.lengthCm} >= 0)
        AND (${table.widthCm} IS NULL OR ${table.widthCm} >= 0)
        AND (${table.heightCm} IS NULL OR ${table.heightCm} >= 0)`,
    ),
  ],
)

export const chinaOutboundBoxes = pgTable(
  'china_outbound_boxes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    shipmentId: uuid('shipment_id').notNull(),
    palletId: uuid('pallet_id'),
    userId: uuid('user_id').notNull(),
    boxNo: varchar('box_no', { length: 100 }).notNull(),
    inventoryPackingGroupKey: varchar('inventory_packing_group_key', { length: 100 }),
    inventoryPackingGroupBoxIndex: integer('inventory_packing_group_box_index'),
    labelCode: varchar('label_code', { length: 200 }),
    status: varchar('status', { length: 30 }).notNull().default('open'),
    completionStatus: varchar('completion_status', { length: 20 }),
    sortOrder: integer('sort_order').notNull().default(0),
    grossWeightKg: numeric('gross_weight_kg', { precision: 12, scale: 3 }),
    manualCbm: numeric('manual_cbm', { precision: 18, scale: 6 }),
    lengthCm: numeric('length_cm', { precision: 12, scale: 2 }),
    widthCm: numeric('width_cm', { precision: 12, scale: 2 }),
    heightCm: numeric('height_cm', { precision: 12, scale: 2 }),
    sealedAt: timestamp('sealed_at', { withTimezone: true }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'china_outbound_boxes_shipment_workspace_fkey',
      columns: [table.shipmentId, table.userId],
      foreignColumns: [chinaOutboundShipments.id, chinaOutboundShipments.userId],
    }).onDelete('cascade'),
    // A pallet cannot be deleted while a box is still mapped to it.
    foreignKey({
      name: 'china_outbound_boxes_pallet_shipment_workspace_fkey',
      columns: [table.palletId, table.shipmentId, table.userId],
      foreignColumns: [chinaOutboundPallets.id, chinaOutboundPallets.shipmentId, chinaOutboundPallets.userId],
    }).onDelete('restrict'),
    uniqueIndex('china_outbound_boxes_id_shipment_user').on(
      table.id,
      table.shipmentId,
      table.userId,
    ),
    uniqueIndex('china_outbound_boxes_shipment_box_no').on(table.shipmentId, table.boxNo),
    index('china_outbound_boxes_shipment_sort').on(table.shipmentId, table.sortOrder),
    index('china_outbound_boxes_user_shipment').on(table.userId, table.shipmentId),
    index('china_outbound_boxes_pallet').on(table.palletId),
    check('china_outbound_boxes_status_check', sql`${table.status} IN ('open', 'sealed')`),
    check('china_outbound_boxes_completion_status', sql`${table.completionStatus} IS NULL OR ${table.completionStatus} IN ('in_progress', 'completed')`),
    check('china_outbound_boxes_sort_nonnegative', sql`${table.sortOrder} >= 0`),
    check(
      'china_outbound_boxes_measurements_nonnegative',
      sql`(${table.grossWeightKg} IS NULL OR ${table.grossWeightKg} >= 0)
        AND (${table.lengthCm} IS NULL OR ${table.lengthCm} >= 0)
        AND (${table.widthCm} IS NULL OR ${table.widthCm} >= 0)
        AND (${table.heightCm} IS NULL OR ${table.heightCm} >= 0)`,
    ),
  ],
)

export const chinaOutboundBoxItems = pgTable(
  'china_outbound_box_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    boxId: uuid('box_id').notNull(),
    shipmentId: uuid('shipment_id').notNull(),
    shipmentItemId: uuid('shipment_item_id').notNull(),
    userId: uuid('user_id').notNull(),
    quantity: integer('quantity').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    // Per-product measurements allow a mixed physical box to be recomputed on edits.
    grossWeightKg: numeric('gross_weight_kg', { precision: 12, scale: 3 }),
    manualCbm: numeric('manual_cbm', { precision: 18, scale: 6 }),
    lengthCm: numeric('length_cm', { precision: 12, scale: 2 }),
    widthCm: numeric('width_cm', { precision: 12, scale: 2 }),
    heightCm: numeric('height_cm', { precision: 12, scale: 2 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'china_outbound_box_items_box_shipment_workspace_fkey',
      columns: [table.boxId, table.shipmentId, table.userId],
      foreignColumns: [chinaOutboundBoxes.id, chinaOutboundBoxes.shipmentId, chinaOutboundBoxes.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'china_outbound_box_items_shipment_item_workspace_fkey',
      columns: [table.shipmentItemId, table.shipmentId, table.userId],
      foreignColumns: [
        chinaOutboundShipmentItems.id,
        chinaOutboundShipmentItems.shipmentId,
        chinaOutboundShipmentItems.userId,
      ],
    }).onDelete('cascade'),
    uniqueIndex('china_outbound_box_items_box_shipment_item').on(
      table.boxId,
      table.shipmentItemId,
    ),
    index('china_outbound_box_items_shipment_user').on(table.shipmentId, table.userId),
    index('china_outbound_box_items_shipment_item').on(table.shipmentItemId),
    check('china_outbound_box_items_quantity_positive', sql`${table.quantity} > 0`),
    check('china_outbound_box_items_sort_nonnegative', sql`${table.sortOrder} >= 0`),
  ],
)

export const inventoryAdjustmentSlips = pgTable(
  'inventory_adjustment_slips',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inventoryId: uuid('inventory_id')
      .notNull()
      .references(() => inventory.id),
    userId: uuid('user_id').notNull(),
    sku: varchar('sku', { length: 100 }).notNull(),
    productName: text('product_name').notNull(),
    optionName: varchar('option_name', { length: 200 }),
    warehouseZone: varchar('warehouse_zone', { length: 100 }),
    sectorCode: varchar('sector_code', { length: 100 }),
    adjustmentReason: adjustmentReasonEnum('adjustment_reason').notNull(),
    delta: integer('delta').notNull(),
    note: text('note'),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    registeredBy: uuid('registered_by'),
    registeredByName: text('registered_by_name'),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('inventory_adjustment_slips_user_created').on(table.userId, table.createdAt),
    index('inventory_adjustment_slips_status').on(table.status),
    index('inventory_adjustment_slips_inventory_id').on(table.inventoryId),
  ],
)

// ─── Phase 5: Product Management ────────────────────────────────

export const productStatusEnum = pgEnum('product_status', [
  'draft',
  'active',
  'inactive',
  'deleted',
])

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    internalSku: varchar('internal_sku', { length: 100 }).notNull(),
    name: text('name').notNull(),
    description: text('description'),
    basePrice: numeric('base_price', { precision: 12, scale: 2 }).notNull(),
    costPrice: numeric('cost_price', { precision: 12, scale: 2 }),
    categoryId: varchar('category_id', { length: 100 }),
    warehouseLocation: varchar('warehouse_location', { length: 200 }),
    defaultCarrierId: varchar('default_carrier_id', { length: 50 }),
    /** SaaS 등록 배송비(원가) — 재고관리에서 수동 입력. NULL 허용. (Phase 8 / migration 012) */
    shippingCost: numeric('shipping_cost', { precision: 12, scale: 2 }),
    /** 재고관리 대상 여부. TRUE 인 상품만 재고관리 페이지에 노출/추적. (migration 023) */
    manageInventory: boolean('manage_inventory').notNull().default(false),
    status: productStatusEnum('status').notNull().default('draft'),
    purchasingStatus: varchar('purchasing_status', { length: 50 }).notNull().default('active'),
    purchasingStatusNote: text('purchasing_status_note'),
    purchasingStatusUpdatedAt: timestamp('purchasing_status_updated_at', { withTimezone: true }),
    images: jsonb('images').$type<Array<{ url: string; sortOrder: number }>>(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('products_user_sku').on(table.userId, table.internalSku),
    index('products_user_status').on(table.userId, table.status),
    index('products_user_purchasing_status').on(table.userId, table.purchasingStatus),
  ],
)

export const productChangeLogs = pgTable(
  'product_change_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    oldValue: text('old_value'),
    newValue: text('new_value'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('product_change_logs_product_id').on(table.productId),
    index('product_change_logs_created_at').on(table.createdAt),
  ],
)

export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    sku: varchar('sku', { length: 100 }).notNull(),
    optionName: varchar('option_name', { length: 200 }),
    optionValues: jsonb('option_values').$type<Record<string, string>>(),
    priceAdjustment: numeric('price_adjustment', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('product_variants_product_sku').on(table.productId, table.sku),
    index('product_variants_sku_idx').on(table.sku),
  ],
)

export const productMarketplaceLinks = pgTable(
  'product_marketplace_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id').references(() => productVariants.id),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    marketplaceProductId: varchar('marketplace_product_id', { length: 200 }).notNull(),
    marketplaceCategoryId: varchar('marketplace_category_id', { length: 200 }),
    marketplaceCategoryName: text('marketplace_category_name'),
    syncStatus: varchar('sync_status', { length: 50 }).notNull().default('synced'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    lastSyncError: text('last_sync_error'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('product_marketplace_links_unique').on(
      table.marketplaceId,
      table.marketplaceProductId,
    ),
    index('product_marketplace_links_product').on(table.productId),
  ],
)

export const categoryMappings = pgTable(
  'category_mappings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    internalCategory: varchar('internal_category', { length: 200 }).notNull(),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    marketplaceCategoryId: varchar('marketplace_category_id', { length: 200 }).notNull(),
    marketplaceCategoryName: text('marketplace_category_name'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('category_mappings_unique').on(
      table.userId,
      table.internalCategory,
      table.marketplaceId,
    ),
  ],
)

// ─── 매핑 시스템 ────────────────────────────────────────────────
// 기존 product_name_mappings / product_option_mappings / product_bundle_items
// 3개 테이블은 migration 021 에서 drop. 신규 mapping_codes 기반 시스템은
// 다음 phase 에서 추가 (사방넷 매핑코드 방식 — 1차: 마켓수집 → 매핑코드,
// 2차: 매핑코드 → 재고 SKU N개 + 각 수량).

// ─── Company Settings ────────────────────────────────────────────

export const companySettings = pgTable(
  'company_settings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    companyName: varchar('company_name', { length: 200 }).notNull().default(''),
    phone: varchar('phone', { length: 50 }).notNull().default(''),
    address: text('address').notNull().default(''),
    zipCode: varchar('zip_code', { length: 10 }).notNull().default(''),
    businessRegistrationNumber: varchar('business_registration_number', { length: 30 }).notNull().default(''),
    representativeName: varchar('representative_name', { length: 100 }).notNull().default(''),
    businessType: varchar('business_type', { length: 200 }).notNull().default(''),
    businessItem: varchar('business_item', { length: 200 }).notNull().default(''),
    bankAccount: text('bank_account').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('company_settings_user_id').on(table.userId),
  ],
)

export const sidebarMenuSettings = pgTable(
  'sidebar_menu_settings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    menuOrder: jsonb('menu_order').$type<{
      version: number
      sections: string[]
      items: Record<string, string[]>
    }>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sidebar_menu_settings_user_id').on(table.userId),
  ],
)

// ─── Operations: Shared Sales & Quotes ───────────────────────────
// Sales and quotes use immutable product/cost snapshots. `products` remains
// the authoritative current catalog; changing a current item must never
// change the margin of an already-created sales or quote record.

// Customer master data is shared by the canonical workspace owner.  Sales and
// quotes only point at it for convenience; their displayed customer details
// stay as independent historical snapshots.
export const quoteClients = pgTable(
  'quote_clients',
  {
    b2bPin: varchar('b2b_pin', { length: 5 }),
    dormant: boolean('dormant').notNull().default(false),
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    clientName: text('client_name').notNull().default(''),
    clientGroup: text('client_group').notNull().default(''),
    funtasticId: text('funtastic_id').notNull().default(''),
    representativeName: text('representative_name').notNull().default(''),
    contactName: text('contact_name').notNull().default(''),
    contactPhone: varchar('contact_phone', { length: 200 }).notNull().default(''),
    businessRegistrationNumber: varchar('business_registration_number', { length: 100 }).notNull().default(''),
    taxInvoiceEmail: varchar('tax_invoice_email', { length: 320 }).notNull().default(''),
    address: text('address').notNull().default(''),
    recipientName: text('recipient_name').notNull().default(''),
    recipientTitle: text('recipient_title').notNull().default(''),
    recipientPhone: varchar('recipient_phone', { length: 200 }).notNull().default(''),
    deliveryMessage: text('delivery_message').notNull().default(''),
    memo: text('memo').notNull().default(''),
    createdByUserId: uuid('created_by_user_id'),
    updatedByUserId: uuid('updated_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('quote_clients_user_name_idx').on(table.userId, table.clientName),
    index('quote_clients_user_business_registration_idx').on(table.userId, table.businessRegistrationNumber),
  ],
)

export const quoteSales = pgTable(
  'quote_sales',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    clientId: varchar('client_id', { length: 160 }).notNull(),
    customerId: uuid('customer_id').references(() => quoteClients.id, { onDelete: 'set null' }),
    saleNumber: varchar('sale_number', { length: 80 }),
    saleDate: date('sale_date').notNull().defaultNow(),
    customerName: text('customer_name').notNull().default(''),
    contactName: text('contact_name').notNull().default(''),
    status: varchar('status', { length: 30 }).notNull().default('pending'),
    shippingStatus: varchar('shipping_status', { length: 30 }).notNull().default('pending'),
    shippingDate: date('shipping_date'),
    paymentStatus: varchar('payment_status', { length: 30 }).notNull().default('unpaid'),
    paymentDate: date('payment_date'),
    memo: text('memo'),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    vatAmount: numeric('vat_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    totalCost: numeric('total_cost', { precision: 14, scale: 2 }).notNull().default('0'),
    grossProfit: numeric('gross_profit', { precision: 14, scale: 2 }).notNull().default('0'),
    createdByUserId: uuid('created_by_user_id'),
    updatedByUserId: uuid('updated_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('quote_sales_user_client_id_unique').on(table.userId, table.clientId),
    uniqueIndex('quote_sales_user_sale_number_unique')
      .on(table.userId, table.saleNumber)
      .where(sql`${table.saleNumber} IS NOT NULL AND btrim(${table.saleNumber}) <> ''`),
    index('quote_sales_user_date_updated_idx').on(table.userId, table.saleDate, table.updatedAt),
    index('quote_sales_user_status_idx').on(table.userId, table.status, table.updatedAt),
    index('quote_sales_user_customer_idx').on(table.userId, table.customerId),
  ],
)

export const quoteSaleItems = pgTable(
  'quote_sale_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => quoteSales.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    sku: varchar('sku', { length: 100 }),
    productName: text('product_name').notNull().default(''),
    optionName: text('option_name').notNull().default(''),
    quantity: integer('quantity').notNull().default(1),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull().default('0'),
    unitCostSnapshot: numeric('unit_cost_snapshot', { precision: 14, scale: 2 }).notNull().default('0'),
    vatIncluded: boolean('vat_included').notNull().default(false),
    note: text('note').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('quote_sale_items_sale_sort_idx').on(table.saleId, table.sortOrder, table.createdAt),
    index('quote_sale_items_product_idx').on(table.productId),
    index('quote_sale_items_user_sku_idx').on(table.userId, table.sku),
  ],
)

// Operational sales files are shared with the workspace just like their
// parent sales record.  Binary data stays out of the JSON details snapshot so
// it can be accessed/downloaded through an authenticated route only.
export const quoteSaleAttachments = pgTable(
  'quote_sale_attachments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => quoteSales.id, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    contentType: varchar('content_type', { length: 160 }).notNull().default('application/octet-stream'),
    fileSize: integer('file_size').notNull(),
    fileData: customType<{ data: Buffer }>({
      dataType() {
        return 'bytea'
      },
    })('file_data').notNull(),
    createdByUserId: uuid('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('quote_sale_attachments_sale_created_idx').on(table.saleId, table.createdAt),
    index('quote_sale_attachments_user_sale_idx').on(table.userId, table.saleId),
    check('quote_sale_attachments_file_size_check', sql`${table.fileSize} > 0`),
  ],
)

export const quotes = pgTable(
  'quotes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    clientId: varchar('client_id', { length: 160 }).notNull(),
    customerId: uuid('customer_id').references(() => quoteClients.id, { onDelete: 'set null' }),
    quoteNumber: varchar('quote_number', { length: 80 }),
    saleId: uuid('sale_id').references(() => quoteSales.id, { onDelete: 'set null' }),
    issueDate: date('issue_date').notNull().defaultNow(),
    recipient: text('recipient').notNull().default(''),
    recipientTitle: text('recipient_title').notNull().default(''),
    intro: text('intro').notNull().default(''),
    supplierSnapshot: jsonb('supplier_snapshot').$type<Record<string, string>>().notNull().default({}),
    notes: jsonb('notes').$type<string[]>().notNull().default([]),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    vatAmount: numeric('vat_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    printCount: integer('print_count').notNull().default(0),
    lastPrintedAt: timestamp('last_printed_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id'),
    updatedByUserId: uuid('updated_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('quotes_user_client_id_unique').on(table.userId, table.clientId),
    uniqueIndex('quotes_user_quote_number_unique')
      .on(table.userId, table.quoteNumber)
      .where(sql`${table.quoteNumber} IS NOT NULL AND btrim(${table.quoteNumber}) <> ''`),
    index('quotes_user_issue_updated_idx').on(table.userId, table.issueDate, table.updatedAt),
    index('quotes_user_sale_idx').on(table.userId, table.saleId, table.updatedAt),
    index('quotes_user_customer_idx').on(table.userId, table.customerId),
    index('quotes_sale_idx').on(table.saleId),
  ],
)

export const quoteItems = pgTable(
  'quote_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    quoteId: uuid('quote_id')
      .notNull()
      .references(() => quotes.id, { onDelete: 'cascade' }),
    saleItemId: uuid('sale_item_id').references(() => quoteSaleItems.id, { onDelete: 'set null' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    sku: varchar('sku', { length: 100 }),
    productName: text('product_name').notNull().default(''),
    optionName: text('option_name').notNull().default(''),
    quantity: integer('quantity').notNull().default(1),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull().default('0'),
    unitCostSnapshot: numeric('unit_cost_snapshot', { precision: 14, scale: 2 }).notNull().default('0'),
    vatIncluded: boolean('vat_included').notNull().default(false),
    note: text('note').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('quote_items_quote_sort_idx').on(table.quoteId, table.sortOrder, table.createdAt),
    index('quote_items_sale_item_idx').on(table.saleItemId),
    index('quote_items_product_idx').on(table.productId),
    index('quote_items_user_sku_idx').on(table.userId, table.sku),
  ],
)

// ─── Phase 8: Marketplace Inquiries ────────────────────────────
// 마켓플레이스 문의 수집 (migration 013).
// Coupang 우선 — Naver는 별도 quick task로 분리.
// inquiry_type: 'product' | 'callcenter' | 'online' (Coupang 3종)

export const inquiries = pgTable(
  'inquiries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    marketplaceInquiryId: varchar('marketplace_inquiry_id', { length: 255 }).notNull(),
    marketplaceOrderId: varchar('marketplace_order_id', { length: 255 }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    inquiryType: varchar('inquiry_type', { length: 50 }).notNull(),
    question: text('question').notNull(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('inquiries_user_market_external_uniq').on(
      table.userId, table.marketplaceId, table.marketplaceInquiryId,
    ),
    index('inquiries_order_id_idx').on(table.orderId),
    index('inquiries_user_marketplace_idx').on(table.userId, table.marketplaceId),
    index('inquiries_user_requested_at_idx').on(table.userId, table.requestedAt.desc()),
  ],
)

export const inquiryReplyJobs = pgTable(
  'inquiry_reply_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inquiryId: uuid('inquiry_id')
      .notNull()
      .references(() => inquiries.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull(),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    state: varchar('state', { length: 30 }).notNull().default('pending'),
    draftText: text('draft_text').notNull().default(''),
    draftVersion: integer('draft_version').notNull().default(0),
    authorType: varchar('author_type', { length: 20 }).notNull().default('manual'),
    authorId: uuid('author_id'),
    botDraftBy: varchar('bot_draft_by', { length: 120 }),
    needsHumanReview: boolean('needs_human_review').notNull().default(false),
    reviewReason: text('review_reason'),
    draftUpdatedAt: timestamp('draft_updated_at', { withTimezone: true }),
    approvedText: text('approved_text'),
    approvedVersion: integer('approved_version'),
    approvedRevision: varchar('approved_revision', { length: 64 }),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    holdReason: text('hold_reason'),
    completionSource: varchar('completion_source', { length: 30 }),
    claimId: varchar('claim_id', { length: 64 }),
    lastClaimId: varchar('last_claim_id', { length: 64 }),
    workerId: varchar('worker_id', { length: 120 }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    lastErrorCode: varchar('last_error_code', { length: 80 }),
    lastErrorSummary: text('last_error_summary'),
    marketplaceReceiptId: varchar('marketplace_receipt_id', { length: 255 }),
    externalAnsweredAt: timestamp('external_answered_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('inquiry_reply_jobs_inquiry_id_uniq').on(table.inquiryId),
    index('inquiry_reply_jobs_workspace_state_market_idx').on(
      table.workspaceId,
      table.state,
      table.marketplaceId,
    ),
    index('inquiry_reply_jobs_workspace_updated_idx').on(table.workspaceId, table.updatedAt),
  ],
)

export const inquiryReplyEvents = pgTable(
  'inquiry_reply_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => inquiryReplyJobs.id, { onDelete: 'cascade' }),
    inquiryId: uuid('inquiry_id')
      .notNull()
      .references(() => inquiries.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull(),
    eventType: varchar('event_type', { length: 40 }).notNull(),
    fromState: varchar('from_state', { length: 30 }),
    toState: varchar('to_state', { length: 30 }).notNull(),
    actorType: varchar('actor_type', { length: 20 }).notNull(),
    actorId: uuid('actor_id'),
    draftVersion: integer('draft_version').notNull(),
    snapshotRevision: varchar('snapshot_revision', { length: 64 }),
    approvedBodySnapshot: text('approved_body_snapshot'),
    note: text('note'),
    errorCode: varchar('error_code', { length: 80 }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('inquiry_reply_events_inquiry_created_idx').on(table.inquiryId, table.createdAt),
    index('inquiry_reply_events_job_created_idx').on(table.jobId, table.createdAt),
    index('inquiry_reply_events_workspace_created_idx').on(table.workspaceId, table.createdAt),
  ],
)

// ─── Job Logs ───────────────────────────────────────────────────

export const jobLogs = pgTable('job_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  jobType: varchar('job_type', { length: 50 }).notNull(),
  marketplaceId: varchar('marketplace_id', { length: 50 }),
  connectionId: uuid('connection_id'),
  status: varchar('status', { length: 20 }).notNull().default('queued'),
  ordersCollected: integer('orders_collected'),
  claimsCollected: integer('claims_collected'),
  errorMessage: text('error_message'),
  /**
   * 사용자에게 진행 상황을 보여주는 사람용 메시지.
   * 워커가 단계별로 갱신: "변경된 주문 조회 중...", "5건 처리 중 (3/5)" 등.
   */
  progressMessage: text('progress_message'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
})


// ─── Admin: Account Management (Phase 9) ────────────────────────

export const userRoleEnum = pgEnum('user_role', ['super_admin', 'admin'])

export const userProfiles = pgTable(
  'user_profiles',
  {
    id: uuid('id').primaryKey(), // FK to auth.users.id (declared in migration SQL)
    email: text('email').notNull(),
    role: userRoleEnum('role').notNull().default('admin'),
    displayName: text('display_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    createdBy: uuid('created_by'), // FK to user_profiles.id, nullable for backfilled rows
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    deactivatedBy: uuid('deactivated_by'),
  },
  (table) => [
    uniqueIndex('user_profiles_email_idx').on(table.email),
    index('user_profiles_role_idx').on(table.role),
    index('user_profiles_active_idx').on(table.deactivatedAt),
  ],
)

export type UserProfile = typeof userProfiles.$inferSelect
export type UserRole = (typeof userRoleEnum.enumValues)[number]

// Account-specific authorization; business data still belongs to the shared workspace.
export const userMenuPermissions = pgTable('user_menu_permissions', {
  userId: uuid('user_id').primaryKey().references(() => userProfiles.id, { onDelete: 'cascade' }),
  allowedMenus: jsonb('allowed_menus').$type<string[] | null>(),
  readOnlyMenus: text('read_only_menus').array().notNull().default(sql`ARRAY[]::text[]`),
  newProductsReadOnly: boolean('new_products_read_only').notNull().default(false),
  canDeletePurchases: boolean('can_delete_purchases').notNull().default(false),
  updatedBy: uuid('updated_by').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const auditActionEnum = pgEnum('audit_action', [
  'account.create',
  'account.role_change',
  'account.menu_permissions_change',
  'account.deactivate',
  'account.reactivate',
  'account.password_reset',
  'password.self_change',
])

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actorId: uuid('actor_id').notNull(),
    action: auditActionEnum('action').notNull(),
    targetId: uuid('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorId, table.createdAt),
    index('audit_logs_target_idx').on(table.targetId, table.createdAt),
    index('audit_logs_action_idx').on(table.action, table.createdAt),
  ],
)

export type AuditLog = typeof auditLogs.$inferSelect
export type AuditAction = (typeof auditActionEnum.enumValues)[number]

// ─── Admin: Dev Log ─────────────────────────────────────────────
// 개발 작업 일지 — 팀 3인(상철/기환/지은) 공동 기록.
// 사용자별 데이터 아님 (관리자 메뉴 내부 공유 테이블).

export const DEV_LOG_AUTHORS = ["상철", "기환", "지은"] as const
export type DevLogAuthor = (typeof DEV_LOG_AUTHORS)[number]

export const devLogEntries = pgTable(
  "dev_log_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    author: varchar("author", { length: 20 }).notNull().$type<DevLogAuthor>(),
    logDate: date("log_date").notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("dev_log_entries_log_date_idx").on(table.logDate, table.createdAt),
  ],
)

// ─── Mapping Codes (사방넷 방식) ─────────────────────────────────
// migration 022 — Phase B 매핑 시스템 재설계.
//
// mapping_codes      = 셀러가 정의하는 통합 식별자 (예: "MC-A001")
// mapping_sources    = 마켓상품(±옵션) → 매핑코드 (1차/2차 매핑 통합)
// mapping_components = 매핑코드 → 내부 SKU + 수량 (단품=1, 세트=N)
//
// option_id 는 NOT NULL DEFAULT '' — Postgres unique 가 NULL 동등 비교를
// 하지 않아 중복 방지가 깨지는 이슈를 피하기 위함.

export const mappingCodes = pgTable(
  'mapping_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    code: varchar('code', { length: 100 }).notNull(),
    name: text('name').notNull(),
    note: text('note'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('mapping_codes_user_code_uniq').on(table.userId, table.code),
    index('mapping_codes_user_active_idx').on(table.userId, table.isActive),
  ],
)

export const mappingSources = pgTable(
  'mapping_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    mappingCodeId: uuid('mapping_code_id')
      .notNull()
      .references(() => mappingCodes.id, { onDelete: 'cascade' }),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    marketplaceProductId: varchar('marketplace_product_id', { length: 100 }).notNull(),
    marketplaceOptionId: varchar('marketplace_option_id', { length: 100 }).notNull().default(''),
    productNameSnapshot: text('product_name_snapshot'),
    optionNameSnapshot: text('option_name_snapshot'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('mapping_sources_user_market_product_option_uniq').on(
      table.userId,
      table.marketplaceId,
      table.marketplaceProductId,
      table.marketplaceOptionId,
    ),
    index('mapping_sources_code_id_idx').on(table.mappingCodeId),
    index('mapping_sources_user_market_idx').on(table.userId, table.marketplaceId),
    index('mapping_sources_user_product_idx').on(table.userId, table.marketplaceProductId),
  ],
)

export const mappingComponents = pgTable(
  'mapping_components',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    mappingCodeId: uuid('mapping_code_id')
      .notNull()
      .references(() => mappingCodes.id, { onDelete: 'cascade' }),
    sku: varchar('sku', { length: 100 }).notNull(),
    quantity: integer('quantity').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('mapping_components_user_code_sku_uniq').on(
      table.userId,
      table.mappingCodeId,
      table.sku,
    ),
    index('mapping_components_code_id_idx').on(table.mappingCodeId),
    index('mapping_components_user_sku_idx').on(table.userId, table.sku),
  ],
)

// ─── Scan Logs ───────────────────────────────────────────────────
// 바코드 스캔 이력 — 정상/중복/비정상 모두 기록 (migration 020).
// 상세 페이지의 "바코드 스캔 여부" 섹션에서 이 테이블을 조회한다.

export const scanLogs = pgTable(
  'scan_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    shipmentId: uuid('shipment_id').references(() => shipments.id, { onDelete: 'set null' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    trackingNumber: varchar('tracking_number', { length: 100 }).notNull(),
    /** ok=정상, duplicate=중복, not_found=비정상 */
    status: varchar('status', { length: 20 }).notNull(),
    scannedAt: timestamp('scanned_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('scan_logs_order_id_idx').on(table.orderId),
    index('scan_logs_shipment_id_idx').on(table.shipmentId),
    index('scan_logs_user_id_scanned_at_idx').on(table.userId, table.scannedAt),
  ],
)

export const cancelledWaybillRecalls = pgTable(
  'cancelled_waybill_recalls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    normalizedTrackingNumber: varchar('normalized_tracking_number', { length: 100 }).notNull(),
    trackingNumber: varchar('tracking_number', { length: 100 }).notNull(),
    recallStatus: varchar('recall_status', { length: 40 }).notNull().default('pending'),
    blockReasonCode: varchar('block_reason_code', { length: 40 }),
    logisticsBlockedAt: timestamp('logistics_blocked_at', { withTimezone: true }),
    logisticsBlockedCount: integer('logistics_blocked_count').notNull().default(0),
    logisticsBlockedBy: uuid('logistics_blocked_by'),
    recalledAt: timestamp('recalled_at', { withTimezone: true }),
    recalledBy: uuid('recalled_by'),
    recalledByLabel: varchar('recalled_by_label', { length: 120 }),
    sourceType: varchar('source_type', { length: 40 }).notNull().default('saas_order'),
    recallCategory: varchar('recall_category', { length: 40 }).notNull().default('cancel'),
    officeCategory: varchar('office_category', { length: 40 }).notNull().default('cancel'),
    officeSubReason: varchar('office_sub_reason', { length: 80 }),
    classificationReason: text('classification_reason'),
    classificationSource: varchar('classification_source', { length: 30 }).notNull().default('auto'),
    sabangnetOrderId: varchar('sabangnet_order_id', { length: 200 }),
    matchedInboundDate: date('matched_inbound_date'),
    cancelApprovalReady: boolean('cancel_approval_ready').notNull().default(false),
    discardedWaybillKind: varchar('discarded_waybill_kind', { length: 40 }),
    externalMarketplaceId: varchar('external_marketplace_id', { length: 50 }),
    externalMarketplaceOrderId: varchar('external_marketplace_order_id', { length: 200 }),
    externalOrderId: uuid('external_order_id'),
    externalSku: varchar('external_sku', { length: 100 }),
    externalProductName: text('external_product_name'),
    externalOptionName: text('external_option_name'),
    externalQuantity: integer('external_quantity'),
    externalRecipientName: varchar('external_recipient_name', { length: 200 }),
    externalShippingAddress: text('external_shipping_address'),
    externalCancelStatus: varchar('external_cancel_status', { length: 40 }),
    externalReason: text('external_reason'),
    registeredBy: varchar('registered_by', { length: 120 }),
    registeredAt: timestamp('registered_at', { withTimezone: true }),
    sabangnetCancelStatus: varchar('sabangnet_cancel_status', { length: 30 }).notNull().default('pending'),
    sabangnetCancelledAt: timestamp('sabangnet_cancelled_at', { withTimezone: true }),
    sabangnetCancelError: text('sabangnet_cancel_error'),
    mallCancelStatus: varchar('mall_cancel_status', { length: 30 }).notNull().default('pending'),
    mallCancelApprovedAt: timestamp('mall_cancel_approved_at', { withTimezone: true }),
    mallCancelError: text('mall_cancel_error'),
    cjCancelStatus: varchar('cj_cancel_status', { length: 30 }).notNull().default('pending'),
    cjCancelledAt: timestamp('cj_cancelled_at', { withTimezone: true }),
    exchangeReturnStatus: varchar('exchange_return_status', { length: 30 }).notNull().default('not_applicable'),
    exchangeReturnUpdatedAt: timestamp('exchange_return_updated_at', { withTimezone: true }),
    specialReviewStatus: varchar('special_review_status', { length: 30 }).notNull().default('not_applicable'),
    specialReviewNote: text('special_review_note'),
    specialReviewUpdatedAt: timestamp('special_review_updated_at', { withTimezone: true }),
    linkedClaimId: uuid('linked_claim_id'),
    linkedInquiryId: uuid('linked_inquiry_id'),
    exchangeReturnClaimType: varchar('exchange_return_claim_type', { length: 30 }),
    customerClaimReason: text('customer_claim_reason'),
    customerClaimsSellerFault: boolean('customer_claims_seller_fault').notNull().default(false),
    warehouseInspectionStatus: varchar('warehouse_inspection_status', { length: 30 }).notNull().default('not_applicable'),
    warehouseInspectedAt: timestamp('warehouse_inspected_at', { withTimezone: true }),
    warehouseInspectedBy: uuid('warehouse_inspected_by'),
    warehouseInspectedByLabel: varchar('warehouse_inspected_by_label', { length: 120 }),
    warehouseIssueTags: jsonb('warehouse_issue_tags').$type<string[]>().notNull().default([]),
    warehouseMemo: text('warehouse_memo'),
    warehouseMediaUrls: jsonb('warehouse_media_urls').$type<string[]>().notNull().default([]),
    restockEligible: boolean('restock_eligible'),
    siteProcessStatus: varchar('site_process_status', { length: 30 }).notNull().default('not_applicable'),
    siteProcessedAt: timestamp('site_processed_at', { withTimezone: true }),
    siteProcessNote: text('site_process_note'),
    sabangnetClaimStatus: varchar('sabangnet_claim_status', { length: 30 }).notNull().default('not_applicable'),
    sabangnetClaimProcessedAt: timestamp('sabangnet_claim_processed_at', { withTimezone: true }),
    restockStatus: varchar('restock_status', { length: 30 }).notNull().default('not_applicable'),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoneBy: uuid('undone_by'),
    undoneByLabel: varchar('undone_by_label', { length: 120 }),
    undoneReason: text('undone_reason'),
    webhookNotifiedAt: timestamp('webhook_notified_at', { withTimezone: true }),
    webhookLastEvent: varchar('webhook_last_event', { length: 80 }),
    cancelFollowupError: text('cancel_followup_error'),
    cancelFollowupNote: text('cancel_followup_note'),
    cancelFollowupUpdatedBy: varchar('cancel_followup_updated_by', { length: 120 }),
    cancelFollowupUpdatedAt: timestamp('cancel_followup_updated_at', { withTimezone: true }),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('cancelled_waybill_recalls_user_tracking_uniq').on(
      table.userId,
      table.normalizedTrackingNumber,
    ),
    index('cancelled_waybill_recalls_user_status_updated_idx').on(
      table.userId,
      table.recallStatus,
      table.updatedAt,
    ),
  ],
)

export const inboundSchedules = pgTable(
  'inbound_schedules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    scheduleKey: varchar('schedule_key', { length: 150 }).notNull(),
    title: text('title').notNull(),
    expectedDate: date('expected_date').notNull(),
    source: varchar('source', { length: 40 }).notNull().default('daouoffice'),
    status: varchar('status', { length: 30 }).notNull().default('scheduled'),
    notes: text('notes'),
    registeredBy: varchar('registered_by', { length: 120 }),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('inbound_schedules_user_key_uniq').on(table.userId, table.scheduleKey),
    index('inbound_schedules_user_date_status_idx').on(
      table.userId,
      table.expectedDate,
      table.status,
    ),
  ],
)

export const inboundScheduleItems = pgTable(
  'inbound_schedule_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => inboundSchedules.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    sku: varchar('sku', { length: 100 }),
    productCode: varchar('product_code', { length: 100 }),
    barcode: varchar('barcode', { length: 120 }),
    productName: text('product_name').notNull(),
    normalizedProductName: text('normalized_product_name').notNull().default(''),
    optionName: text('option_name'),
    expectedQty: integer('expected_qty').notNull(),
    boxCount: integer('box_count'),
    boxNo: text('box_no'),
    palletTag: text('pallet_tag'),
    location: text('location'),
    memo: text('memo'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('inbound_schedule_items_schedule_idx').on(table.scheduleId),
    index('inbound_schedule_items_user_sku_idx').on(table.userId, table.sku),
    index('inbound_schedule_items_user_product_idx').on(table.userId, table.productId),
  ],
)

export interface UnshippedReprintQueueItemPayload {
  sku: string | null
  productCode?: string | null
  barcode?: string | null
  productName: string
  optionName?: string | null
  quantity: number
}

export const unshippedReprintQueue = pgTable(
  'unshipped_reprint_queue',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    status: varchar('status', { length: 40 }).notNull().default('awaiting_inbound_reprint'),
    originType: varchar('origin_type', { length: 40 }).notNull().default('soldout_unshipped'),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    marketplaceId: varchar('marketplace_id', { length: 50 }).notNull(),
    marketplaceOrderId: varchar('marketplace_order_id', { length: 200 }).notNull(),
    discardedTrackingNumber: varchar('discarded_tracking_number', { length: 100 }).notNull(),
    normalizedDiscardedTrackingNumber: varchar('normalized_discarded_tracking_number', {
      length: 100,
    }).notNull(),
    newTrackingNumber: varchar('new_tracking_number', { length: 100 }),
    orderedAt: timestamp('ordered_at', { withTimezone: true }),
    recalledAt: timestamp('recalled_at', { withTimezone: true }).defaultNow().notNull(),
    recalledBy: uuid('recalled_by'),
    recalledByLabel: varchar('recalled_by_label', { length: 120 }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    reprintedAt: timestamp('reprinted_at', { withTimezone: true }),
    cancelledExcludedAt: timestamp('cancelled_excluded_at', { withTimezone: true }),
    recipientName: varchar('recipient_name', { length: 200 }),
    shippingAddress: text('shipping_address'),
    items: jsonb('items')
      .$type<UnshippedReprintQueueItemPayload[]>()
      .notNull()
      .default([]),
    memo: text('memo'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('unshipped_reprint_queue_user_waybill_order_uniq').on(
      table.userId,
      table.normalizedDiscardedTrackingNumber,
      table.marketplaceId,
      table.marketplaceOrderId,
    ),
    index('unshipped_reprint_queue_user_status_fifo_idx').on(
      table.userId,
      table.status,
      table.orderedAt,
      table.recalledAt,
      table.createdAt,
    ),
    index('unshipped_reprint_queue_user_order_idx').on(table.userId, table.orderId),
  ],
)

// Operations: shared AI account usage board.

export const gptAccounts = pgTable(
  'gpt_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
      userId: uuid('user_id').notNull(),
      name: varchar('name', { length: 100 }).notNull(),
      email: varchar('email', { length: 255 }),
      secondaryEmail: varchar('secondary_email', { length: 255 }),
      loginMethod: varchar('login_method', { length: 50 }),
      loginId: varchar('login_id', { length: 255 }),
      renewalDueOn: date('renewal_due_on'),
      status: varchar('status', { length: 30 }).notNull().default('in_use'),
    currentUserName: varchar('current_user_name', { length: 100 }),
    dailyLimit: varchar('daily_limit', { length: 100 }),
    dailyResetTime: varchar('daily_reset_time', { length: 10 }),
    weeklyResetAt: timestamp('weekly_reset_at', { withTimezone: true }),
    fiveHourLimit: varchar('five_hour_limit', { length: 100 }),
    fiveHourLimitPeriod: varchar('five_hour_limit_period', { length: 10 }),
      weeklyLimit: varchar('weekly_limit', { length: 100 }),
    resetAvailableCount: integer('reset_available_count').notNull().default(0),
    sharedUse: boolean('shared_use').notNull().default(false),
    notes: text('notes'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('gpt_accounts_user_name_uniq').on(table.userId, table.name),
    index('gpt_accounts_user_sort_idx').on(table.userId, table.sortOrder),
    index('gpt_accounts_user_status_idx').on(table.userId, table.status),
  ],
)

export const gptAccountMessages = pgTable(
  'gpt_account_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => gptAccounts.id, { onDelete: 'cascade' }),
    authorName: varchar('author_name', { length: 100 }),
    eventType: varchar('event_type', { length: 50 }).notNull().default('memo'),
    message: text('message').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('gpt_account_messages_account_created_idx').on(table.accountId, table.createdAt),
    index('gpt_account_messages_user_created_idx').on(table.userId, table.createdAt),
  ],
)

export const gptAccountSessions = pgTable(
  'gpt_account_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => gptAccounts.id, { onDelete: 'cascade' }),
    userName: varchar('user_name', { length: 100 }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    status: varchar('status', { length: 30 }).notNull().default('active'),
  },
  (table) => [
    index('gpt_account_sessions_account_started_idx').on(table.accountId, table.startedAt),
    index('gpt_account_sessions_user_status_idx').on(table.userId, table.status),
  ],
)

export const gptAccountWaitlist = pgTable(
  'gpt_account_waitlist',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => gptAccounts.id, { onDelete: 'cascade' }),
    userName: varchar('user_name', { length: 100 }).notNull(),
    status: varchar('status', { length: 30 }).notNull().default('waiting'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [
    index('gpt_account_waitlist_account_status_idx').on(table.accountId, table.status, table.createdAt),
    index('gpt_account_waitlist_user_status_idx').on(table.userId, table.status),
  ],
)

export const gptAccountUsers = pgTable(
  'gpt_account_users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('gpt_account_users_user_name_uniq').on(table.userId, table.name),
    index('gpt_account_users_user_sort_idx').on(table.userId, table.sortOrder),
  ],
)

// Android SMS bridge for short-lived PicklePlus verification messages.
export const smsBridgePairings = pgTable(
  'sms_bridge_pairings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    accountId: uuid('account_id').references(() => gptAccounts.id, { onDelete: 'set null' }),
    deviceLabel: varchar('device_label', { length: 100 }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sms_bridge_pairings_token_hash_uniq').on(table.tokenHash),
    index('sms_bridge_pairings_user_expires_idx').on(table.userId, table.expiresAt),
  ],
)

export const smsBridgeDevices = pgTable(
  'sms_bridge_devices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    accountId: uuid('account_id').references(() => gptAccounts.id, { onDelete: 'set null' }),
    name: varchar('name', { length: 100 }).notNull(),
    phoneLabel: varchar('phone_label', { length: 100 }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    appVersion: varchar('app_version', { length: 30 }),
    platform: varchar('platform', { length: 30 }).notNull().default('android'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sms_bridge_devices_token_hash_uniq').on(table.tokenHash),
    index('sms_bridge_devices_user_idx').on(table.userId, table.createdAt),
    index('sms_bridge_devices_account_idx').on(table.accountId),
  ],
)

export const smsBridgeMessages = pgTable(
  'sms_bridge_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    deviceId: uuid('device_id').notNull().references(() => smsBridgeDevices.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id').references(() => gptAccounts.id, { onDelete: 'set null' }),
    provider: varchar('provider', { length: 30 }).notNull().default('pickleplus'),
    sender: varchar('sender', { length: 100 }),
    body: text('body').notNull(),
    verificationCode: varchar('verification_code', { length: 12 }),
    dedupeHash: varchar('dedupe_hash', { length: 64 }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sms_bridge_messages_dedupe_hash_uniq').on(table.dedupeHash),
    index('sms_bridge_messages_user_received_idx').on(table.userId, table.receivedAt),
    index('sms_bridge_messages_account_received_idx').on(table.accountId, table.receivedAt),
  ],
)

export const dealEvents = pgTable(
  'deal_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    platform: varchar('platform', { length: 30 }).notNull().default('kakao'),
    dealType: varchar('deal_type', { length: 30 }).notNull(),
    title: text('title').notNull(),
    productId: varchar('product_id', { length: 100 }),
    productCode: varchar('product_code', { length: 100 }),
    options: text('options'),
    regularPrice: integer('regular_price'),
    dealPrice: integer('deal_price').notNull(),
    unitCost: integer('unit_cost'),
    shippingCost: integer('shipping_cost').notNull().default(0),
    stock: integer('stock').notNull().default(500),
    dailyCapacity: integer('daily_capacity').notNull().default(500),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    applicationStartsOn: date('application_starts_on'),
    applicationEndsOn: date('application_ends_on'),
    minimumDiscountRate: integer('minimum_discount_rate'),
    appliedProductCount: integer('applied_product_count'),
    discountCode: varchar('discount_code', { length: 50 }),
    externalPromotionId: varchar('external_promotion_id', { length: 50 }),
    campaignName: varchar('campaign_name', { length: 100 }),
    dailyBudget: integer('daily_budget'),
    searchBid: integer('search_bid'),
    recommendationBid: integer('recommendation_bid'),
    sourceKey: varchar('source_key', { length: 100 }),
    status: varchar('status', { length: 30 }).notNull().default('draft'),
    contact: varchar('contact', { length: 50 }),
    notes: text('notes'),
    checklist: jsonb('checklist').$type<Array<{ key: string; label: string; completed: boolean }>>().notNull().default([]),
    soldQuantity: integer('sold_quantity').notNull().default(0),
    salesAmount: integer('sales_amount').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('deal_events_user_date_idx').on(table.userId, table.startsOn),
    index('deal_events_user_status_idx').on(table.userId, table.status),
    uniqueIndex('deal_events_user_source_key_uniq').on(table.userId, table.sourceKey),
  ],
)

export const sourcingMeetings = pgTable(
  'sourcing_meetings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    meetingDate: date('meeting_date').notNull(),
    title: text('title').notNull(),
    status: varchar('status', { length: 30 }).notNull().default('open'),
    createdByUserId: uuid('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('sourcing_meetings_workspace_date_idx').on(table.userId, table.meetingDate, table.createdAt),
  ],
)

export const sourcingItems = pgTable(
  'sourcing_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    meetingId: uuid('meeting_id').references(() => sourcingMeetings.id, { onDelete: 'set null' }),
    ownerOperatorId: uuid('owner_operator_id'),
    createdByUserId: uuid('created_by_user_id'),
    sourcePlatform: varchar('source_platform', { length: 30 }).notNull().default('coupang'),
    sourceTitle: text('source_title').notNull(),
    productOption: text('product_option'),
    sourceUrl: text('source_url'),
    imageUrl: text('image_url'),
    imageFileName: text('image_file_name'),
    imageContentType: varchar('image_content_type', { length: 160 }),
    imageFileSize: integer('image_file_size'),
    imageFileData: customType<{ data: Buffer }>({
      dataType() {
        return 'bytea'
      },
    })('image_file_data'),
    chinaUnitPriceCny: numeric('china_unit_price_cny', { precision: 14, scale: 2 }),
    unitShippingCny: numeric('unit_shipping_cny', { precision: 18, scale: 6 }),
    shippingChargeType: varchar('shipping_charge_type', { length: 20 }).notNull().default('unit'),
    shippingBundleQuantity: integer('shipping_bundle_quantity'),
    exchangeRateKrw: numeric('exchange_rate_krw', { precision: 14, scale: 4 }),
    calculatedCostKrw: integer('calculated_cost_krw'),
    domesticSaleUrl: text('domestic_sale_url'),
    domesticSalePrice: integer('domestic_sale_price'),
    detailPageUrl: text('detail_page_url'),
    memo1: text('memo_1'),
    memo2: text('memo_2'),
    category: varchar('category', { length: 120 }),
    sourceRank: integer('source_rank'),
    sourcePrice: integer('source_price'),
    keyword: varchar('keyword', { length: 200 }),
    status: varchar('status', { length: 30 }).notNull().default('captured'),
    selected1688Url: text('selected_1688_url'),
    selectedAt: timestamp('selected_at', { withTimezone: true }),
    passedAt: timestamp('passed_at', { withTimezone: true }),
    passedNewProductId: uuid('passed_new_product_id'),
    memo: text('memo'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('sourcing_items_user_status_idx').on(table.userId, table.status),
    index('sourcing_items_user_updated_idx').on(table.userId, table.updatedAt),
  ],
)

export const sourcingCandidates = pgTable(
  'sourcing_candidates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => sourcingItems.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 30 }).notNull().default('1688'),
    title: text('title'),
    candidateUrl: text('candidate_url').notNull(),
    imageUrl: text('image_url'),
    priceText: varchar('price_text', { length: 100 }),
    supplierName: varchar('supplier_name', { length: 200 }),
    matchScore: integer('match_score'),
    isSelected: boolean('is_selected').notNull().default(false),
    memo: text('memo'),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('sourcing_candidates_item_created_idx').on(table.itemId, table.createdAt),
    index('sourcing_candidates_user_created_idx').on(table.userId, table.createdAt),
  ],
)

// ─── Operations: AI Detail Page Drafts ────────────────────────────────

export const detailPageJobs = pgTable(
  'detail_page_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    requestedByUserId: uuid('requested_by_user_id').notNull(),
    clientJobKey: varchar('client_job_key', { length: 160 }).notNull(),
    productId: varchar('product_id', { length: 120 }).notNull(),
    sku: varchar('sku', { length: 100 }).notNull(),
    productName: text('product_name').notNull(),
    optionName: text('option_name'),
    purchaseUrl: text('purchase_url'),
    productSnapshot: jsonb('product_snapshot').$type<Record<string, string>>().notNull().default({}),
    imageUrls: jsonb('image_urls').$type<string[]>().notNull().default([]),
    template: varchar('template', { length: 120 }).notNull().default('기본 상품 상세'),
    note: text('note'),
    status: varchar('status', { length: 30 }).notNull().default('queued'),
    errorMessage: text('error_message'),
    figmaFileKey: varchar('figma_file_key', { length: 120 }).notNull(),
    figmaNodeId: varchar('figma_node_id', { length: 120 }),
    figmaUrl: text('figma_url'),
    claimedByDeviceId: uuid('claimed_by_device_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('detail_page_jobs_user_client_key_uniq').on(table.userId, table.clientJobKey),
    index('detail_page_jobs_user_status_created_idx').on(table.userId, table.status, table.createdAt),
    index('detail_page_jobs_file_status_created_idx').on(table.figmaFileKey, table.status, table.createdAt),
  ],
)

export const figmaBridgePairings = pgTable(
  'figma_bridge_pairings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    deviceLabel: varchar('device_label', { length: 100 }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('figma_bridge_pairings_token_hash_uniq').on(table.tokenHash),
    index('figma_bridge_pairings_user_expires_idx').on(table.userId, table.expiresAt),
  ],
)

export const figmaBridgeDevices = pgTable(
  'figma_bridge_devices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    figmaFileKey: varchar('figma_file_key', { length: 120 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    pluginVersion: varchar('plugin_version', { length: 30 }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('figma_bridge_devices_token_hash_uniq').on(table.tokenHash),
    index('figma_bridge_devices_user_created_idx').on(table.userId, table.createdAt),
    index('figma_bridge_devices_user_file_idx').on(table.userId, table.figmaFileKey),
  ],
)

export const figmaBridgeCommands = pgTable(
  'figma_bridge_commands',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    figmaFileKey: varchar('figma_file_key', { length: 120 }).notNull(),
    commandType: varchar('command_type', { length: 40 }).notNull(),
    targetFrameName: text('target_frame_name').notNull(),
    targetNodeName: text('target_node_name').notNull(),
    imageUrl: text('image_url').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default({}),
    status: varchar('status', { length: 30 }).notNull().default('queued'),
    errorMessage: text('error_message'),
    claimedByDeviceId: uuid('claimed_by_device_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('figma_bridge_commands_file_status_created_idx').on(
      table.figmaFileKey,
      table.status,
      table.createdAt,
    ),
    index('figma_bridge_commands_user_created_idx').on(table.userId, table.createdAt),
  ],
)

export interface TradeFreight24OrderEntry {
  orderId: string
  strategy?: string | null
  tonnage?: string | null
  vehicleType?: string | null
  status: 'registered' | 'adopted' | 'assigned' | 'cancelled' | 'cancelled_competing' | 'completed'
  fareKrw?: number | null
  cancelReason?: string | null
  updatedAt?: string | null
}

export const tradeShipments = pgTable(
  'trade_shipments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    chinaOutboundShipmentId: uuid('china_outbound_shipment_id').references(
      () => chinaOutboundShipments.id,
      { onDelete: 'set null' },
    ),
    shipmentCode: varchar('shipment_code', { length: 120 }),
    title: text('title').notNull().default(''),
    blNumber: varchar('bl_number', { length: 120 }),
    normalizedBlNumber: varchar('normalized_bl_number', { length: 120 }),
    departureDate: date('departure_date'),
    expectedArrivalDate: date('expected_arrival_date'),
    cartonCount: integer('carton_count'),
    cbm: numeric('cbm', { precision: 12, scale: 3 }),
    grossWeightKg: numeric('gross_weight_kg', { precision: 12, scale: 3 }),
    loadingType: varchar('loading_type', { length: 30 }).notNull().default('pallet'),
    forwarderName: varchar('forwarder_name', { length: 200 }),
    originPort: varchar('origin_port', { length: 120 }),
    destinationPort: varchar('destination_port', { length: 120 }),
    customsStatus: varchar('customs_status', { length: 30 }).notNull().default('pending'),
    customsClearedAt: timestamp('customs_cleared_at', { withTimezone: true }),
    cargoMtNo: varchar('cargo_mt_no', { length: 120 }),
    customsProgressSummary: text('customs_progress_summary'),
    customsSyncedAt: timestamp('customs_synced_at', { withTimezone: true }),
    customsRawPayload: jsonb('customs_raw_payload').$type<Record<string, unknown> | null>(),
    dispatchStatus: varchar('dispatch_status', { length: 30 }).notNull().default('none'),
    freight24OrderIds: jsonb('freight24_order_ids')
      .$type<TradeFreight24OrderEntry[]>()
      .notNull()
      .default([]),
    confirmedVehicleType: varchar('confirmed_vehicle_type', { length: 120 }),
    confirmedTonnage: varchar('confirmed_tonnage', { length: 80 }),
    initialFareKrw: integer('initial_fare_krw'),
    agreedFareKrw: integer('agreed_fare_krw'),
    driverName: varchar('driver_name', { length: 120 }),
    vehicleNumber: varchar('vehicle_number', { length: 80 }),
    driverPhoneMasked: varchar('driver_phone_masked', { length: 60 }),
    pickleCallStatus: varchar('pickle_call_status', { length: 30 }).notNull().default('none'),
    bulkManualConfirmed: boolean('bulk_manual_confirmed'),
    pickupLocation: varchar('pickup_location', { length: 200 }).notNull().default('인천 항동7가'),
    pickupEta: timestamp('pickup_eta', { withTimezone: true }),
    arrivalLocation: varchar('arrival_location', { length: 200 }).notNull().default('광주 직동창고'),
    arrivalEta: timestamp('arrival_eta', { withTimezone: true }),
    callSummary: text('call_summary'),
    pickleCalledAt: timestamp('pickle_called_at', { withTimezone: true }),
    memo: text('memo'),
    source: varchar('source', { length: 40 }).notNull().default('manual'),
    updatedBy: varchar('updated_by', { length: 120 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('trade_shipments_user_bl_uniq')
      .on(table.userId, table.normalizedBlNumber)
      .where(sql`${table.normalizedBlNumber} IS NOT NULL AND ${table.normalizedBlNumber} <> ''`),
    uniqueIndex('trade_shipments_user_china_shipment_uniq')
      .on(table.userId, table.chinaOutboundShipmentId)
      .where(sql`${table.chinaOutboundShipmentId} IS NOT NULL`),
    uniqueIndex('trade_shipments_user_code_uniq')
      .on(table.userId, table.shipmentCode)
      .where(sql`${table.shipmentCode} IS NOT NULL AND ${table.shipmentCode} <> ''`),
    index('trade_shipments_user_pipeline_idx').on(
      table.userId,
      table.customsStatus,
      table.dispatchStatus,
      table.expectedArrivalDate,
      table.updatedAt,
    ),
    check('trade_shipments_loading_type_check', sql`${table.loadingType} IN ('bulk_manual', 'pallet')`),
    check(
      'trade_shipments_customs_status_check',
      sql`${table.customsStatus} IN ('pending', 'in_clearance', 'cleared', 'hold')`,
    ),
    check(
      'trade_shipments_dispatch_status_check',
      sql`${table.dispatchStatus} IN ('none', 'quoted', 'registered', 'assigned', 'driver_confirmed', 'cancelled', 'completed')`,
    ),
    check(
      'trade_shipments_pickle_call_status_check',
      sql`${table.pickleCallStatus} IN ('none', 'pending', 'calling', 'completed', 'no_answer', 'declined', 'failed')`,
    ),
    check(
      'trade_shipments_source_check',
      sql`${table.source} IN ('manual', 'bot', 'china_outbound', 'unipass')`,
    ),
  ],
)

// ─── Import Cost Review Batches (0081) ───────────────────────────

export const costImportBatches = pgTable(
  'cost_import_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    batchCode: text('batch_code').notNull(),
    title: text('title').notNull(),
    arrivalDate: date('arrival_date'),
    loadingType: text('loading_type').notNull().default('pallet'),
    totalBlCbm: numeric('total_bl_cbm'),
    namhwaTotalKrw: bigint('namhwa_total_krw', { mode: 'number' }),
    importVatKrw: bigint('import_vat_krw', { mode: 'number' }),
    inlandTransportKrw: bigint('inland_transport_krw', { mode: 'number' }),
    allocatedLogisticsAd1Krw: bigint('allocated_logistics_ad1_krw', { mode: 'number' }),
    isProvisional: boolean('is_provisional').notNull().default(false),
    itemCount: integer('item_count').notNull().default(0),
    status: text('status').notNull().default('pending_review'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('cost_import_batches_user_code_uniq').on(table.userId, table.batchCode),
    index('cost_import_batches_user_arrival_idx').on(
      table.userId,
      table.arrivalDate,
      table.createdAt,
    ),
    check(
      'cost_import_batches_loading_type_check',
      sql`${table.loadingType} IN ('pallet', 'bulk_manual', 'ssj_separate')`,
    ),
    check(
      'cost_import_batches_status_check',
      sql`${table.status} IN ('pending_review', 'partially_confirmed', 'confirmed')`,
    ),
  ],
)

export const costImportBatchItems = pgTable(
  'cost_import_batch_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => costImportBatches.id, { onDelete: 'cascade' }),
    lineNo: integer('line_no').notNull(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    boxNo: text('box_no'),
    boxCount: integer('box_count'),
    palletTag: text('pallet_tag'),
    sku: text('sku').notNull(),
    productName: text('product_name').notNull(),
    optionName: text('option_name'),
    quantity: integer('quantity').notNull(),
    warehouseType: text('warehouse_type'),
    location: text('location'),
    weightKg: numeric('weight_kg'),
    rawCbm: numeric('raw_cbm'),
    allocatedCbm: numeric('allocated_cbm'),
    exchangeRate: numeric('exchange_rate'),
    unitPriceCny: numeric('unit_price_cny'),
    unitPriceKrw: numeric('unit_price_krw'),
    cnShippingUnitCny: numeric('cn_shipping_unit_cny'),
    cnShippingUnitKrw: numeric('cn_shipping_unit_krw'),
    krLogisticsTotalKrw: numeric('kr_logistics_total_krw'),
    krLogisticsUnitKrw: numeric('kr_logistics_unit_krw'),
    calculatedUnitCostKrw: numeric('calculated_unit_cost_krw').notNull(),
    previousUnitCostKrw: numeric('previous_unit_cost_krw'),
    diffKrw: numeric('diff_krw'),
    diffPct: numeric('diff_pct'),
    anomalyFlags: jsonb('anomaly_flags').$type<string[]>().notNull().default([]),
    anomalyNote: text('anomaly_note'),
    priceSource: text('price_source'),
    confirmStatus: text('confirm_status').notNull().default('pending'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    confirmedBy: text('confirmed_by'),
    appliedMasterCostBeforeKrw: numeric('applied_master_cost_before_krw'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('cost_import_batch_items_batch_line_uniq').on(table.batchId, table.lineNo),
    index('cost_import_batch_items_user_sku_idx').on(table.userId, table.sku),
    index('cost_import_batch_items_user_confirm_status_idx').on(table.userId, table.confirmStatus),
    check(
      'cost_import_batch_items_confirm_status_check',
      sql`${table.confirmStatus} IN ('pending', 'confirmed', 'held')`,
    ),
  ],
)

// ─── Sales Report & P&L Analytics (0082) ─────────────────────────

export const salesReportSnapshots = pgTable(
  'sales_report_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    reportMonth: text('report_month').notNull(),
    snapshotKey: text('snapshot_key').notNull(),
    snapshotType: text('snapshot_type').notNull().default('excel_report'),
    title: text('title').notNull(),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    asOfDate: date('as_of_date').notNull(),
    monthTotalDays: integer('month_total_days').notNull(),
    progressDays: integer('progress_days').notNull(),
    generalProgressRate: numeric('general_progress_rate').notNull().default('0'),
    coupangRocketRoundsTotal: integer('coupang_rocket_rounds_total').notNull().default(9),
    coupangRocketRoundsDone: integer('coupang_rocket_rounds_done').notNull().default(0),
    coupangProgressRate: numeric('coupang_progress_rate').notNull().default('0'),
    isDefault: boolean('is_default').notNull().default(false),
    sourceFilename: text('source_filename'),
    confirmedSalesKrw: numeric('confirmed_sales_krw').notNull().default('0'),
    expectedRemainingSalesKrw: numeric('expected_remaining_sales_krw').notNull().default('0'),
    projectedMonthSalesKrw: numeric('projected_month_sales_krw').notNull().default('0'),
    platformFeeKrw: numeric('platform_fee_krw').notNull().default('0'),
    expectedSettlementKrw: numeric('expected_settlement_krw').notNull().default('0'),
    projectedSettlementKrw: numeric('projected_settlement_krw').notNull().default('0'),
    productCostKrw: numeric('product_cost_krw').notNull().default('0'),
    vatNetKrw: numeric('vat_net_krw').notNull().default('0'),
    salesVatKrw: numeric('sales_vat_krw').notNull().default('0'),
    purchaseCostVatKrw: numeric('purchase_cost_vat_krw').notNull().default('0'),
    otherInputVatKrw: numeric('other_input_vat_krw').notNull().default('0'),
    parcelCount: integer('parcel_count').notNull().default(0),
    paidShippingKrw: numeric('paid_shipping_krw').notNull().default('0'),
    actualShippingCostKrw: numeric('actual_shipping_cost_krw').notNull().default('0'),
    boxCostKrw: numeric('box_cost_krw').notNull().default('0'),
    grossProfitKrw: numeric('gross_profit_krw').notNull().default('0'),
    grossProfitRate: numeric('gross_profit_rate').notNull().default('0'),
    projectedGrossProfitKrw: numeric('projected_gross_profit_krw').notNull().default('0'),
    salesExclShippingKrw: numeric('sales_excl_shipping_krw').notNull().default('0'),
    netSalesExclShippingKrw: numeric('net_sales_excl_shipping_krw').notNull().default('0'),
    profitExclShippingKrw: numeric('profit_excl_shipping_krw').notNull().default('0'),
    profitRateExclShipping: numeric('profit_rate_excl_shipping').notNull().default('0'),
    prevMonthTotalSalesKrw: numeric('prev_month_total_sales_krw'),
    prevMonthSamePeriodKrw: numeric('prev_month_same_period_krw'),
    prev2MonthTotalSalesKrw: numeric('prev2_month_total_sales_krw'),
    prev2MonthSamePeriodKrw: numeric('prev2_month_same_period_krw'),
    prevMonthNonSpecialSalesKrw: numeric('prev_month_non_special_sales_krw'),
    projectedNonSpecialSalesKrw: numeric('projected_non_special_sales_krw'),
    newProductSalesKrw: numeric('new_product_sales_krw').notNull().default('0'),
    newProductProjectedSalesKrw: numeric('new_product_projected_sales_krw').notNull().default('0'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sales_report_snapshots_user_month_key_uniq').on(
      table.userId,
      table.reportMonth,
      table.snapshotKey,
    ),
    index('sales_report_snapshots_user_month_default_idx').on(
      table.userId,
      table.reportMonth,
      table.isDefault,
      table.asOfDate,
    ),
    check(
      'sales_report_snapshots_type_check',
      sql`${table.snapshotType} IN ('excel_report', 'final_combined', 'live_aggregate', 'historical_summary')`,
    ),
  ],
)

export const salesReportChannelRows = pgTable(
  'sales_report_channel_rows',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => salesReportSnapshots.id, { onDelete: 'cascade' }),
    rowOrder: integer('row_order').notNull(),
    channelGroup: text('channel_group').notNull(),
    salesTypeLabel: text('sales_type_label').notNull(),
    siteName: text('site_name').notNull(),
    mallName: text('mall_name'),
    mallAccountId: text('mall_account_id'),
    ownerEntity: text('owner_entity'),
    excludedFromSubtotal: boolean('excluded_from_subtotal').notNull().default(false),
    generalSalesKrw: numeric('general_sales_krw').notNull().default('0'),
    alwaysEventSalesKrw: numeric('always_event_sales_krw').notNull().default('0'),
    eventSalesKrw: numeric('event_sales_krw').notNull().default('0'),
    paidShippingKrw: numeric('paid_shipping_krw').notNull().default('0'),
    confirmedSalesKrw: numeric('confirmed_sales_krw').notNull().default('0'),
    expectedRemainingSalesKrw: numeric('expected_remaining_sales_krw').notNull().default('0'),
    projectedMonthSalesKrw: numeric('projected_month_sales_krw').notNull().default('0'),
    feeRate: numeric('fee_rate'),
    platformFeeKrw: numeric('platform_fee_krw').notNull().default('0'),
    expectedSettlementKrw: numeric('expected_settlement_krw').notNull().default('0'),
    productCostKrw: numeric('product_cost_krw').notNull().default('0'),
    vatNetKrw: numeric('vat_net_krw').notNull().default('0'),
    parcelCount: integer('parcel_count').notNull().default(0),
    actualShippingCostKrw: numeric('actual_shipping_cost_krw').notNull().default('0'),
    boxCostKrw: numeric('box_cost_krw').notNull().default('0'),
    grossProfitKrw: numeric('gross_profit_krw').notNull().default('0'),
    grossProfitRate: numeric('gross_profit_rate').notNull().default('0'),
    netSalesExclShippingKrw: numeric('net_sales_excl_shipping_krw').notNull().default('0'),
    profitExclShippingKrw: numeric('profit_excl_shipping_krw').notNull().default('0'),
    profitRateExclShipping: numeric('profit_rate_excl_shipping').notNull().default('0'),
    otherInputVatKrw: numeric('other_input_vat_krw').notNull().default('0'),
    purchaseCostVatKrw: numeric('purchase_cost_vat_krw').notNull().default('0'),
    salesVatKrw: numeric('sales_vat_krw').notNull().default('0'),
    recent3mAvgKrw: numeric('recent_3m_avg_krw'),
    vsRecent3mRatio: numeric('vs_recent_3m_ratio'),
    prevMonthSalesKrw: numeric('prev_month_sales_krw'),
    vsPrevMonthRatio: numeric('vs_prev_month_ratio'),
    prevMonthSamePeriodKrw: numeric('prev_month_same_period_krw'),
    vsPrevSamePeriodRatio: numeric('vs_prev_same_period_ratio'),
    orderCount: integer('order_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sales_report_channel_rows_snapshot_order_uniq').on(table.snapshotId, table.rowOrder),
    index('sales_report_channel_rows_snapshot_group_idx').on(table.snapshotId, table.channelGroup),
    check(
      'sales_report_channel_rows_group_check',
      sql`${table.channelGroup} IN ('B2B', 'SPECIAL', 'B2C')`,
    ),
  ],
)

export const salesReportSkuRows = pgTable(
  'sales_report_sku_rows',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => salesReportSnapshots.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull(),
    productName: text('product_name').notNull(),
    optionName: text('option_name'),
    quantity: integer('quantity').notNull().default(0),
    orderCount: integer('order_count').notNull().default(0),
    salesKrw: numeric('sales_krw').notNull().default('0'),
    platformFeeKrw: numeric('platform_fee_krw').notNull().default('0'),
    unitCostKrw: numeric('unit_cost_krw'),
    latestImportUnitCostKrw: numeric('latest_import_unit_cost_krw'),
    latestImportBatchCode: text('latest_import_batch_code'),
    productCostKrw: numeric('product_cost_krw').notNull().default('0'),
    shippingAndBoxCostKrw: numeric('shipping_and_box_cost_krw').notNull().default('0'),
    netProfitKrw: numeric('net_profit_krw').notNull().default('0'),
    profitRate: numeric('profit_rate').notNull().default('0'),
    contributionShare: numeric('contribution_share').notNull().default('0'),
    contributionGrade: text('contribution_grade').notNull().default('F'),
    marginAlert: text('margin_alert').notNull().default('normal'),
    isNewProduct: boolean('is_new_product').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sales_report_sku_rows_snapshot_sku_uniq').on(table.snapshotId, table.sku),
    index('sales_report_sku_rows_snapshot_grade_sales_idx').on(
      table.snapshotId,
      table.contributionGrade,
      table.salesKrw,
    ),
    check(
      'sales_report_sku_rows_grade_check',
      sql`${table.contributionGrade} IN ('S', 'A', 'B', 'C', 'D', 'F', 'N')`,
    ),
    check(
      'sales_report_sku_rows_margin_alert_check',
      sql`${table.marginAlert} IN ('high', 'healthy', 'low', 'negative', 'normal')`,
    ),
  ],
)

export const salesReportMonthlyHistory = pgTable(
  'sales_report_monthly_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    reportMonth: text('report_month').notNull(),
    b2bSalesKrw: numeric('b2b_sales_krw').notNull().default('0'),
    specialSalesKrw: numeric('special_sales_krw').notNull().default('0'),
    b2cSalesKrw: numeric('b2c_sales_krw').notNull().default('0'),
    shippingSalesKrw: numeric('shipping_sales_krw').notNull().default('0'),
    totalSalesKrw: numeric('total_sales_krw').notNull().default('0'),
    grossProfitKrw: numeric('gross_profit_krw'),
    grossProfitRate: numeric('gross_profit_rate'),
    expectedSettlementKrw: numeric('expected_settlement_krw'),
    source: text('source').notNull().default('excel_history'),
    channelBreakdown: jsonb('channel_breakdown').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sales_report_monthly_history_user_month_uniq').on(table.userId, table.reportMonth),
    index('sales_report_monthly_history_user_month_desc_idx').on(table.userId, table.reportMonth),
    check(
      'sales_report_monthly_history_source_check',
      sql`${table.source} IN ('excel_history', 'excel_report', 'final_combined', 'live_aggregate')`,
    ),
  ],
)

// ─── Quarantine Certifications & Overseas Manufacturers (0083) ──

export const quarantineManufacturers = pgTable(
  'quarantine_manufacturers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    manufacturerCode: varchar('manufacturer_code', { length: 60 }).notNull(),
    manufacturerNameEn: text('manufacturer_name_en').notNull().default(''),
    country: varchar('country', { length: 80 }).notNull().default(''),
    category: text('category').notNull().default(''),
    firstRegisteredAt: date('first_registered_at'),
    lastRenewedAt: date('last_renewed_at'),
    latestCivilAppNo: varchar('latest_civil_app_no', { length: 80 }),
    expiresAt: date('expires_at'),
    daysRemaining: integer('days_remaining'),
    status: text('status').notNull().default('유효'),
    totalDeclarations: integer('total_declarations').notNull().default(0),
    declarations2026: integer('declarations_2026').notNull().default(0),
    linkedSkuCount: integer('linked_sku_count').notNull().default(0),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('quarantine_manufacturers_user_code_uniq').on(table.userId, table.manufacturerCode),
    index('quarantine_manufacturers_user_expires_idx').on(table.userId, table.expiresAt),
  ],
)

export const quarantineCertifications = pgTable(
  'quarantine_certifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    receiptNo: varchar('receipt_no', { length: 80 }).notNull(),
    approvalNo: varchar('approval_no', { length: 120 }),
    inspectionType: varchar('inspection_type', { length: 40 }).notNull().default('정밀'),
    manufacturerCode: varchar('manufacturer_code', { length: 60 }),
    manufacturerNameEn: text('manufacturer_name_en'),
    productNameEn: text('product_name_en'),
    productNameKo: text('product_name_ko'),
    materialColorGroup: text('material_color_group'),
    hskCode: varchar('hsk_code', { length: 40 }),
    netWeightKg: numeric('net_weight_kg', { precision: 12, scale: 3 }),
    is100kgQualified: boolean('is_100kg_qualified').notNull().default(false),
    receiptDate: date('receipt_date'),
    approvedAt: date('approved_at'),
    initialExpiresAt: date('initial_expires_at'),
    randomInspectionRcno: varchar('random_inspection_rcno', { length: 80 }),
    randomApprovedAt: date('random_approved_at'),
    allRandomHits: jsonb('all_random_hits').$type<string[]>().notNull().default([]),
    effectiveExpiresAt: date('effective_expires_at'),
    daysRemaining: integer('days_remaining'),
    status: text('status').notNull().default('유효'),
    isExtendedByRandom: boolean('is_extended_by_random').notNull().default(false),
    customsReuseCount: integer('customs_reuse_count').notNull().default(0),
    lastUsedAt: date('last_used_at'),
    linkedSkuCount: integer('linked_sku_count').notNull().default(0),
    linkedSkus: jsonb('linked_skus').$type<string[]>().notNull().default([]),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('quarantine_certifications_user_receipt_uniq').on(table.userId, table.receiptNo),
    index('quarantine_certifications_user_expires_idx').on(table.userId, table.effectiveExpiresAt),
    index('quarantine_certifications_user_mfr_idx').on(table.userId, table.manufacturerCode),
    index('quarantine_certifications_user_random_idx').on(table.userId, table.isExtendedByRandom),
  ],
)

export const quarantineSkuMappings = pgTable(
  'quarantine_sku_mappings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    sourceSheet: text('source_sheet').notNull().default('제품별 검역 정보'),
    rowNo: integer('row_no').notNull(),
    sku: varchar('sku', { length: 120 }).notNull(),
    productName: text('product_name').notNull().default(''),
    optionSpec: text('option_spec'),
    quarantineType: text('quarantine_type').notNull().default('식품검역(기구·용기)'),
    rawTargetFlag: text('raw_target_flag'),
    materials: text('materials'),
    colors: text('colors'),
    manufacturerCode: varchar('manufacturer_code', { length: 60 }),
    manufacturerNameEn: text('manufacturer_name_en'),
    manufacturerExpiresAt: date('manufacturer_expires_at'),
    manufacturerStatus: text('manufacturer_status'),
    certReceiptNos: jsonb('cert_receipt_nos').$type<string[]>().notNull().default([]),
    partCertifications: jsonb('part_certifications')
      .$type<QuarantinePartCertification[]>()
      .notNull()
      .default([]),
    earliestCertExpiresAt: date('earliest_cert_expires_at'),
    hasRandomExtension: boolean('has_random_extension').notNull().default(false),
    legacy100kgText: text('legacy_100kg_text'),
    legacyExpiryText: text('legacy_expiry_text'),
    customsPhotoAndSpecialNotes: text('customs_photo_and_special_notes'),
    isDiscontinued: boolean('is_discontinued').notNull().default(false),
    overallClearanceStatus: text('overall_clearance_status')
      .notNull()
      .default('실적번호미기재(확인필요)'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('quarantine_sku_mappings_user_sheet_row_uniq').on(
      table.userId,
      table.sourceSheet,
      table.rowNo,
    ),
    index('quarantine_sku_mappings_user_sku_idx').on(table.userId, table.sku),
    index('quarantine_sku_mappings_user_status_idx').on(table.userId, table.overallClearanceStatus),
    index('quarantine_sku_mappings_user_mfr_idx').on(table.userId, table.manufacturerCode),
  ],
)

export const quarantineProhibitedItems = pgTable(
  'quarantine_prohibited_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    lineNo: integer('line_no').notNull(),
    sku: varchar('sku', { length: 120 }).notNull(),
    productName: text('product_name').notNull().default(''),
    optionSpec: text('option_spec'),
    quarantineFlag: text('quarantine_flag'),
    banReason: text('ban_reason'),
    materials: text('materials'),
    decision: text('decision'),
    statusNote: text('status_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('quarantine_prohibited_items_user_line_uniq').on(table.userId, table.lineNo),
    index('quarantine_prohibited_items_user_sku_idx').on(table.userId, table.sku),
  ],
)

export const quarantineUnipassNonMfds = pgTable(
  'quarantine_unipass_non_mfds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    reqRqstDt: date('req_rqst_dt'),
    prcsDttm: text('prcs_dttm'),
    orgCd: varchar('org_cd', { length: 40 }),
    orgNm: text('org_nm'),
    formNm: text('form_nm'),
    reqRqstNo: varchar('req_rqst_no', { length: 120 }).notNull().default(''),
    acapNo: varchar('acap_no', { length: 120 }).notNull().default(''),
    apreNo: varchar('apre_no', { length: 120 }).notNull().default(''),
    hsk: varchar('hsk', { length: 40 }),
    prnm: text('prnm'),
    blNo: varchar('bl_no', { length: 160 }),
    status: text('status'),
    factory: text('factory'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('quarantine_unipass_non_mfds_user_key_uniq').on(
      table.userId,
      table.reqRqstNo,
      table.acapNo,
      table.apreNo,
    ),
    index('quarantine_unipass_non_mfds_user_dt_idx').on(table.userId, table.reqRqstDt),
    index('quarantine_unipass_non_mfds_user_org_idx').on(table.userId, table.orgNm),
  ],
)

// ─── Marketing Calendar Events (0086) ────────────────────────────

export const marketingCalendarEvents = pgTable(
  'marketing_calendar_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    externalKey: text('external_key'),
    title: text('title').notNull(),
    channel: text('channel').notNull(),
    channelCode: text('channel_code').notNull().default('other'),
    eventType: text('event_type').notNull().default('기획전'),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    status: text('status').notNull().default('scheduled'),
    sellerBurdenText: text('seller_burden_text'),
    marginGuardrailText: text('margin_guardrail_text'),
    participatingSkuCount: integer('participating_sku_count'),
    participatingSkusSummary: text('participating_skus_summary'),
    externalEventId: text('external_event_id'),
    description: text('description'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('marketing_calendar_events_user_external_key_uniq').on(
      table.userId,
      table.externalKey,
    ),
    index('marketing_calendar_events_user_date_range_idx').on(
      table.userId,
      table.startDate,
      table.endDate,
    ),
    index('marketing_calendar_events_user_channel_idx').on(table.userId, table.channelCode),
    index('marketing_calendar_events_user_status_idx').on(table.userId, table.status),
    check(
      'marketing_calendar_events_date_range_check',
      sql`${table.endDate} >= ${table.startDate}`,
    ),
    check(
      'marketing_calendar_events_sku_count_check',
      sql`${table.participatingSkuCount} IS NULL OR ${table.participatingSkuCount} >= 0`,
    ),
  ],
)

// ─── Settlement Calendar Platform Rules & Entries (0088) ────────

export const settlementPlatformRules = pgTable(
  'settlement_platform_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    externalKey: text('external_key'),
    platformCode: text('platform_code').notNull(),
    platformName: text('platform_name').notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    adminUrl: text('admin_url'),
    payoutBasis: text('payout_basis'),
    businessRegNo: text('business_reg_no'),
    requiresApplication: boolean('requires_application').notNull().default(false),
    applicationNote: text('application_note'),
    invoiceMethod: text('invoice_method').notNull().default('자동발행'),
    requiresManualInvoice: boolean('requires_manual_invoice').notNull().default(false),
    payoutScheduleType: text('payout_schedule_type').notNull().default('monthly_fixed'),
    payoutDay: integer('payout_day'),
    payoutDelayDays: integer('payout_delay_days').notNull().default(14),
    commissionRate: numeric('commission_rate', { precision: 7, scale: 4 }),
    channelGroup: text('channel_group'),
    sortOrder: integer('sort_order').notNull().default(100),
    isActive: boolean('is_active').notNull().default(true),
    source: text('source').notNull().default('daou_master'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('settlement_platform_rules_user_external_key_uniq').on(
      table.userId,
      table.externalKey,
    ),
    uniqueIndex('settlement_platform_rules_user_platform_code_uniq').on(
      table.userId,
      table.platformCode,
    ),
    index('settlement_platform_rules_user_sort_idx').on(
      table.userId,
      table.sortOrder,
      table.platformName,
    ),
  ],
)

export const settlementCalendarEntries = pgTable(
  'settlement_calendar_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    externalKey: text('external_key'),
    platformCode: text('platform_code').notNull(),
    platformName: text('platform_name').notNull(),
    rawLabel: text('raw_label'),
    sourceMonth: text('source_month'),
    payoutDate: date('payout_date').notNull(),
    recordType: text('record_type').notNull().default('actual'),
    expectedAmount: numeric('expected_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    actualAmount: numeric('actual_amount', { precision: 14, scale: 2 }),
    requiresApplication: boolean('requires_application').notNull().default(false),
    applicationStatus: text('application_status').notNull().default('not_required'),
    invoiceMethod: text('invoice_method').notNull().default('자동발행'),
    invoiceStatus: text('invoice_status').notNull().default('pending'),
    depositStatus: text('deposit_status').notNull().default('pending'),
    depositConfirmedAt: timestamp('deposit_confirmed_at', { withTimezone: true }),
    invoiceIssuedAt: timestamp('invoice_issued_at', { withTimezone: true }),
    adminUrl: text('admin_url'),
    source: text('source').notNull().default('manual'),
    memo: text('memo'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('settlement_calendar_entries_user_external_key_uniq').on(
      table.userId,
      table.externalKey,
    ),
    index('settlement_calendar_entries_user_payout_date_idx').on(table.userId, table.payoutDate),
    index('settlement_calendar_entries_user_platform_date_idx').on(
      table.userId,
      table.platformCode,
      table.payoutDate,
    ),
    index('settlement_calendar_entries_user_type_deposit_idx').on(
      table.userId,
      table.recordType,
      table.depositStatus,
    ),
    index('settlement_calendar_entries_user_source_month_idx').on(table.userId, table.sourceMonth),
  ],
)

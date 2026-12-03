import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type ShipmentScope = { userId: string; shipmentId: string }

export async function lockSaasChinaOutboundWorkspace(tx: Transaction, userId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`saas-china-outbound:${userId}`}))`)
}

export async function lockExistingShipmentForDocument(tx: Transaction, scope: ShipmentScope) {
  await lockSaasChinaOutboundWorkspace(tx, scope.userId)
  const rows = await tx.execute(sql`
    SELECT id FROM china_outbound_shipments WHERE user_id = ${scope.userId} AND id = ${scope.shipmentId}
  `)
  if (!rows.length) throw new Error('출고작업을 찾을 수 없습니다.')
}

/** Called under the outbound workspace lock, before releasing reservations. */
export async function deleteUnconfirmedShipmentDocuments(tx: Transaction, scope: ShipmentScope) {
  const [tables] = await tx.execute<{ costs: boolean; drafts: boolean; posts: boolean }>(sql`
    SELECT to_regclass('shipment_landed_costs') IS NOT NULL AS costs,
      to_regclass('shipment_import_document_drafts') IS NOT NULL AS drafts,
      to_regclass('purchasing_inbound_posts') IS NOT NULL AS posts
  `)
  if (tables?.costs) {
    const confirmed = await tx.execute(sql`
      SELECT 1 FROM shipment_landed_costs WHERE user_id = ${scope.userId} AND shipment_id = ${scope.shipmentId}
    `)
    if (confirmed.length) throw new Error('원가를 확정한 출고작업은 삭제할 수 없습니다.')
  }
  if (tables?.drafts) await tx.execute(sql`
    DELETE FROM shipment_import_document_drafts WHERE user_id = ${scope.userId} AND shipment_id = ${scope.shipmentId}
  `)
  if (tables?.posts) await tx.execute(sql`
    DELETE FROM purchasing_inbound_posts WHERE user_id = ${scope.userId} AND shipment_id = ${scope.shipmentId}
  `)
}

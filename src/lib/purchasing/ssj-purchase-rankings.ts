import { unstable_cache } from 'next/cache'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { readEcountPurchasingRawFileRows } from './ecount-purchasing-sync'

export const getSsjPurchaseRankings = unstable_cache(async (workspaceId: string) => {
  const [file] = await db.execute<{ name: string; payload: string; updated_at: string }>(sql`
    SELECT file_name AS name, encode(file_data, 'base64') AS payload, updated_at::text
    FROM purchasing_ecount_raw_files
    WHERE user_id = ${workspaceId}::uuid AND report_kind = 'purchaseHistory'
  `)
  if (!file) return null
  const result = await readEcountPurchasingRawFileRows({
    fileName: file.name,
    fileBuffer: Uint8Array.from(Buffer.from(file.payload, 'base64')).buffer,
  })

  const months = new Map<string, Map<string, number>>()
  const seen = new Set<string>()
  for (const row of result.rows) {
    const dateNo = row['일자-No.']
    const date = /^(20\d{2})(\d{2})\d{2}\s*-/.exec(dateNo ?? '')
    const name = row['품목명']?.trim()
    const sku = row['품목코드']?.trim()
    const quantity = Number((row['구매수량(EA)'] ?? '').replace(/,/g, ''))
    if (!date || !name || !sku || !Number.isFinite(quantity) || quantity <= 0) continue
    const key = JSON.stringify([dateNo, sku, row['구입관리코드'], row['주문서번호 (C)'], quantity])
    if (seen.has(key)) continue
    seen.add(key)
    const month = date[1] + '-' + date[2]
    const products = months.get(month) ?? new Map<string, number>()
    products.set(name, (products.get(name) ?? 0) + quantity)
    months.set(month, products)
  }

  return {
    updatedAt: new Date(file.updated_at).toISOString(),
    months: [...months].sort(([a], [b]) => b.localeCompare(a)).map(([month, products]) => ({
      month,
      products: [...products].sort(([a, aq], [b, bq]) => bq - aq || a.localeCompare(b, 'ko')).slice(0, 30),
    })),
  }
}, ['ssj-purchase-history-rankings'], { revalidate: 120 })

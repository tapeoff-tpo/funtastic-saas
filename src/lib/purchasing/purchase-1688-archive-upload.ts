import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { parseEcountPurchase1688Archive } from './ecount-purchasing-sync'
import { listPurchase1688Archive, savePurchase1688History } from './purchase-1688-archive'

export class PurchaseArchiveFileError extends Error {}

export async function previewOrSavePurchase1688Archive(userId: string, form: FormData) {
  const file = form.get('file')
  const mode = form.get('mode')
  if (mode !== 'preview' && mode !== 'apply') throw new PurchaseArchiveFileError('처리 방식을 확인해주세요.')
  if (!(file instanceof File) || !/\.xlsx$/i.test(file.name) || !file.size) {
    throw new PurchaseArchiveFileError('Ecount 구매현황 엑셀 파일(.xlsx)을 선택해주세요.')
  }
  if (file.size > 4 * 1024 * 1024) throw new PurchaseArchiveFileError('4MB 이하 파일을 올려주세요. 큰 파일은 기간별로 나눠주세요.')

  const parsed = await parseEcountPurchase1688Archive({ fileName: file.name, fileBuffer: await file.arrayBuffer() })
    .catch((error: unknown) => {
      throw new PurchaseArchiveFileError(error instanceof Error ? error.message : '구매현황 파일을 읽지 못했습니다.')
    })
  const { entries, skipped, duplicates } = parsed
  const skus = entries.map((row) => row.sku)
  const matching = mode === 'preview' ? await listPurchase1688Archive(userId, skus) : await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'ecount-purchasing-sync:' + userId}))`)
    const existing = await listPurchase1688Archive(userId, skus, tx)
    await savePurchase1688History(tx, userId, entries)
    return existing
  })
  const savedKeys = new Set(matching.map((row) => JSON.stringify([row.sku, row.orderNumber])))
  const existing = entries.filter((row) => savedKeys.has(JSON.stringify([row.sku, row.orderNumber]))).length
  return { mode, existing, added: entries.length - existing, skipped, duplicates, total: entries.length }
}

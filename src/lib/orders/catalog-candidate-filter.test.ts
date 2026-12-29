// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { and } from 'drizzle-orm'
import { catalogCandidateFilter } from './catalog-candidate-filter'
import { normalizeCatalogMatchKey } from './verified-source-identifier'

const catalog = pgTable('catalog', { name: text('name'), option: text('option'), sku: text('sku') })

describe('catalog candidate SQL prefilter', () => {
  it('preserves the exact results of full JS matching for punctuation, case, suffixes and nulls', async () => {
    const pg = new PGlite()
    try {
      const db = drizzle(pg)
      await pg.exec('CREATE TABLE catalog (name text, option text, sku text)')
      const rows = [
        { name: 'AB-한글_재고관리용', option: 'Blue 10', sku: '1' },
        { name: 'a b 한글', option: 'blue-10_집정리', sku: '2' },
        { name: 'AB한글', option: 'blue-11', sku: '3' },
        { name: 'A_18제곱미터', option: ' 흰 색 ', sku: '4' },
        { name: 'a', option: '흰색', sku: '5' },
        { name: 'I', option: 'X', sku: '6' },
        { name: 'İ', option: 'X', sku: '7' },
        { name: null, option: null, sku: '8' },
        { name: '!', option: ' ', sku: '9' },
      ]
      await db.insert(catalog).values(rows)
      const targets = [...rows, { name: 'aB 한글', option: 'BLUE_10', sku: '' }]
      for (const target of targets) {
        const name = normalizeCatalogMatchKey(target.name)
        const option = normalizeCatalogMatchKey(target.option)
        const match = (row: { name: string | null; option: string | null }) => !!name && !!option && normalizeCatalogMatchKey(row.name) === name && normalizeCatalogMatchKey(row.option) === option
        const filtered = await db.select().from(catalog).where(and(catalogCandidateFilter(catalog.name, name), catalogCandidateFilter(catalog.option, option)))
        expect(filtered.filter(match).map((row) => row.sku).sort()).toEqual(rows.filter(match).map((row) => row.sku).sort())
      }
    } finally { await pg.close() }
  })
})

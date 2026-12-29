/**
 * Browser- and server-safe RFC-4180 CSV/TSV parser for batch ingest UI uploads.
 */
export function parseDelimitedRecords(text: string): Record<string, unknown>[] {
  const cleaned = text.replace(/^\uFEFF/, '')
  const lines: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  const firstLine = cleaned.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ','

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i += 1
      row.push(cell)
      if (row.some((v) => v.trim() !== '')) lines.push(row)
      row = []
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      if (row.some((v) => v.trim() !== '')) lines.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    if (row.some((v) => v.trim() !== '')) lines.push(row)
  }

  if (lines.length < 2) return []
  const headers = lines[0].map((h) => h.trim())
  const records: Record<string, unknown>[] = []

  for (let i = 1; i < lines.length; i += 1) {
    const values = lines[i]
    const obj: Record<string, unknown> = {}
    for (let j = 0; j < headers.length; j += 1) {
      const key = headers[j]
      if (!key) continue
      const val = (values[j] ?? '').trim()
      if (val !== '') {
        obj[key] = val
      }
    }
    if (Object.keys(obj).length > 0) {
      records.push(obj)
    }
  }

  return records
}

import { and, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'

/** Each normalized character must occur in the original text. Keep the JS
 * matcher as the final authority; this predicate is only a safe superset. */
export function catalogCandidateFilter(column: SQLWrapper, normalized: string): SQL {
  if (!normalized) return sql`false`
  const characters = [...new Set(normalized)].slice(0, 4)
  return and(...characters.map((character) => {
    const upper = character.toUpperCase()
    return upper === character
      ? sql`strpos(${column}, ${character}) > 0`
      : or(sql`strpos(${column}, ${character}) > 0`, sql`strpos(${column}, ${upper}) > 0`)
  }))!
}

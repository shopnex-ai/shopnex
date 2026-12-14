// Product search on plain PostgreSQL: every word of the query must match somewhere on the product (in any order), the
// best matches come first, and, when the database has the pg_trgm extension, a misspelled or pluralised word still
// finds its product ("sneekers", "shoes" for "Shoe"). Without the extension the same search works, exact words only.
import { sql, type SQLWrapper } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'

/** A longer query is cut to its first words: each word adds a condition per field to the query */
const MAX_WORDS = 8
/** A shorter word is only matched as written ("mug" must not find "rug") */
const FUZZY_MIN_LENGTH = 4
/** pg_trgm word similarity from which a word counts as the same word misspelled (0 to 1) */
const FUZZY_THRESHOLD = 0.5

export const searchWords = (term: string | undefined) =>
  (term?.trim().split(/\s+/).filter(Boolean) ?? []).slice(0, MAX_WORDS)

export const canMatchFuzzy = (word: string) => word.length >= FUZZY_MIN_LENGTH

export const similar = (word: string, column: SQLWrapper) =>
  sql`word_similarity(${word}, ${column}) >= ${FUZZY_THRESHOLD}`

// Whether pg_trgm is installed, read once per process (a migration installs it when the database allows; a restart
// notices a change). A failed read is not remembered.
let trigram: Promise<boolean> | undefined
export function hasTrigram(conn: Conn): Promise<boolean> {
  trigram ??= conn
    .execute(sql`select 1 as found from pg_extension where extname = 'pg_trgm'`)
    .then((result) => {
      const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as unknown[]
      return rows.length > 0
    })
    .catch(() => {
      trigram = undefined
      return false
    })
  return trigram
}

import { randomUUID } from 'node:crypto'
import type { Database } from './database'
import { readZip } from './zip'
import { RecordValidationError } from './errors'
import { clearTombstones, deletedIds } from './tombstones'

type Row = Record<string, unknown>

/**
 * Restoring an export — in two modes.
 *
 * - **`replace`** (the default, and what the restore button uses): every record
 *   is replaced. A restore should reproduce a known state, and a half-replaced
 *   stash is harder to reason about than a replaced one. Asking for it
 *   explicitly (`mode=replace`) is the guard, so a stray POST can never wipe a
 *   stash.
 * - **`merge`**: the export is **added** to what is here, without discarding
 *   anything. The rules, applied consistently:
 *   - a record with the same id is **updated by the export** — the export is the
 *     thing being brought in, so it wins;
 *   - links are **unioned**: a record's tags are the union of both, not one
 *     side's;
 *   - a record this instance **deleted stays deleted** (the `deleted_record`
 *     table), and its children go with it.
 *
 * Two things are deliberately *not* restored, in either mode:
 * - `account` — never exported in the first place (credentials are not data).
 * - `audit_log` — the log belongs to this instance and should record that an
 *   import happened, not be overwritten by the history of another box.
 */

export type ImportMode = 'replace' | 'merge'

/** Children before parents, so no delete cascades into a row we still need. */
const DELETE_ORDER = [
  'tag_link',
  'project_cut',
  'project_thread',
  'project_notion',
  'project',
  'photo',
  'fabric_swatch',
  'fabric_cut',
  'pattern_file',
  'pattern_step',
  'pattern_requirement',
  'pattern_view',
  'pattern',
  'fabric',
  'thread',
  'notion',
  'tool',
  'tag',
] as const

/** Parents before children, so every foreign key already exists. */
const INSERT_ORDER = [
  'fabric',
  'fabric_cut',
  'thread',
  'notion',
  'tool',
  'pattern',
  'pattern_view',
  'pattern_requirement',
  'pattern_step',
  'project',
  'project_cut',
  'project_thread',
  'project_notion',
  'tag',
  'tag_link',
] as const

/** Which kind of record a table holds — the tombstone's vocabulary. */
const TOMBSTONE_TYPES: Record<string, string> = {
  fabric: 'fabric',
  pattern: 'pattern',
  notion: 'notion',
  thread: 'thread',
  tool: 'tool',
  project: 'project',
}

/** The record table behind each polymorphic tag target, so a merge can tell whether it is still here. */
const TABLE_FOR_ENTITY_TYPE: Record<string, string> = Object.fromEntries(
  Object.entries(TOMBSTONE_TYPES).map(([table, entityType]) => [entityType, table]),
)

/** Tables whose rows are links rather than records: the union rule applies. */
const LINK_TABLES = new Set(['tag_link', 'project_cut', 'project_thread', 'project_notion'])

/** Individually deletable child rows carry their own tombstone, separate from their parent record. */
const CHILD_TOMBSTONE_TYPES = [
  'fabric_cut',
  'fabric_swatch',
  'pattern_file',
  'pattern_view',
  'pattern_requirement',
  'pattern_step',
  'photo',
] as const

export interface ImportResult {
  tables: Record<string, number>
  photoCount: number
  patternFileCount: number
  mode: ImportMode
  /** Merge only: rows the export brought in that were not here. */
  added: number
  /** Merge only: rows the export replaced. */
  updated: number
  /** Merge only: records left as this instance had deleted them. */
  skipped: number
}

interface ForeignKey {
  column: string
  parentTable: string
  /** A nullable reference: the row survives its parent's deletion, with the column cleared. */
  optional: boolean
}

export function importExport(database: Database, zip: Buffer, mode: ImportMode = 'replace'): ImportResult {
  let entries: Map<string, Buffer>
  try {
    entries = readZip(zip)
  } catch {
    throw new RecordValidationError('That file is not a readable zip archive.')
  }

  const manifest = entries.get('boltbook.json')
  if (!manifest) throw new RecordValidationError('That zip has no boltbook.json in it.')

  let document: { format?: unknown; version?: unknown; tables?: unknown }
  try {
    document = JSON.parse(manifest.toString('utf8')) as typeof document
  } catch {
    throw new RecordValidationError('boltbook.json is not valid JSON.')
  }

  if (document.format !== 'boltbook-export') throw new RecordValidationError('That is not a boltbook export.')
  if (document.version !== 1) throw new RecordValidationError(`Unsupported export version: ${String(document.version)}.`)
  if (typeof document.tables !== 'object' || document.tables === null) {
    throw new RecordValidationError('That export has no tables in it.')
  }
  const tables = document.tables as Record<string, Row[]>

  // Columns come from the schema, never from the file, so a hand-edited export
  // can add values but cannot invent an identifier.
  const columnCache = new Map<string, string[]>()
  const columnsOf = (table: string): string[] => {
    const cached = columnCache.get(table)
    if (cached) return cached
    const columns = (database.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((row) => String(row.name))
    columnCache.set(table, columns)
    return columns
  }

  const foreignKeyCache = new Map<string, ForeignKey[]>()
  const foreignKeysOf = (table: string): ForeignKey[] => {
    const cached = foreignKeyCache.get(table)
    if (cached) return cached
    const notNullByColumn = new Map(
      (database.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((row) => [
        String(row.name),
        Number(row.notnull) === 1,
      ]),
    )
    const keys = (database.prepare(`PRAGMA foreign_key_list(${table})`).all() as Row[]).map((row) => ({
      column: String(row.from),
      parentTable: String(row.table),
      optional: notNullByColumn.get(String(row.from)) === false,
    }))
    foreignKeyCache.set(table, keys)
    return keys
  }

  /** The statement for a table, per mode: plain insert, upsert, or union. */
  const statementFor = (table: string, columns: string[]): string => {
    const placeholders = columns.map(() => '?').join(', ')
    const insert = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`
    if (mode === 'merge' && LINK_TABLES.has(table)) {
      // A link is either there or it is not: both sides keep theirs.
      return `${insert} ON CONFLICT DO NOTHING`
    }
    if (mode === 'merge' && columns.includes('id')) {
      // The export wins on a conflicting record.
      const updatable = columns.filter((column) => column !== 'id')
      const assignments = updatable.map((column) => `${column} = excluded.${column}`).join(', ')
      return assignments === '' ? `${insert} ON CONFLICT(id) DO NOTHING` : `${insert} ON CONFLICT(id) DO UPDATE SET ${assignments}`
    }
    return insert
  }

  const counts: Record<string, number> = {}
  let photoCount = 0
  let patternFileCount = 0
  let added = 0
  let updated = 0
  let skipped = 0

  /** Records this instance has deleted, and the children that go with them. */
  const skippedIds = new Map<string, Set<string>>()

  /**
   * A required parent that was deleted here takes its children with it. A
   * nullable reference is different: the record survives its target's deletion
   * (the foreign key clears the column to NULL), so a merge must clear the
   * stale reference and keep the export's row instead of skipping the record.
   */
  const hasSkippedRequiredParent = (table: string, row: Row): boolean => {
    for (const key of foreignKeysOf(table)) {
      if (key.optional) continue
      const value = row[key.column]
      if (value === null || value === undefined) continue
      if (skippedIds.get(key.parentTable)?.has(String(value))) return true
    }
    return false
  }

  const clearSkippedOptionalParents = (table: string, row: Row): void => {
    for (const key of foreignKeysOf(table)) {
      if (!key.optional) continue
      const value = row[key.column]
      if (value === null || value === undefined) continue
      if (skippedIds.get(key.parentTable)?.has(String(value))) row[key.column] = null
    }
  }

  /**
   * A photo names its parent by type and id, with no foreign key for
   * `hasSkippedRequiredParent` to follow, so a deleted record's photo needs
   * this separate check or it comes back as an orphan row.
   */
  const isDeletedEntity = (entityType: unknown, entityId: unknown): boolean => {
    const table = TABLE_FOR_ENTITY_TYPE[String(entityType)]
    return table !== undefined && skippedIds.get(table)?.has(String(entityId)) === true
  }

  const rememberSkipped = (table: string, row: Row): void => {
    const id = row.id
    if (id === null || id === undefined) return
    let ids = skippedIds.get(table)
    if (!ids) {
      ids = new Set()
      skippedIds.set(table, ids)
    }
    ids.add(String(id))
  }

  const skipRow = (table: string, row: Row): boolean => {
    const id = row.id
    const ownTombstone =
      id !== null && id !== undefined && skippedIds.get(table)?.has(String(id)) === true
    if (ownTombstone) {
      rememberSkipped(table, row)
      skipped += 1
      return true
    }
    if (mode !== 'merge') return false
    if (hasSkippedRequiredParent(table, row) || isDeletedEntity(row.entity_type, row.entity_id)) {
      rememberSkipped(table, row)
      skipped += 1
      return true
    }
    clearSkippedOptionalParents(table, row)
    return false
  }

  const recordKey = (table: string, row: Row): string => {
    const columns = columnsOf(table)
    const idColumns = columns.filter((column) => column === 'id' || column.endsWith('_id') || column === 'entity_id')
    return idColumns.map((column) => String(row[column] ?? '')).join(':')
  }

  /** Insert a row, and say whether it was new or a replacement. */
  const insert = (table: string, row: Row): void => {
    const columns = columnsOf(table).filter((column) => column in row)
    if (columns.length === 0) return
    const placeholders = columns.map(() => '?').join(', ')
    const values = columns.map((column) => (row[column] ?? null) as string | number | bigint | Uint8Array | null)
    const statement = statementFor(table, columns)
    if (mode === 'merge' && !LINK_TABLES.has(table) && TOMBSTONE_TYPES[table]) {
      // Only the *records* are counted for the report: a cut, a view or a
      // photo is part of a record, not a record of its own.
      const keyColumn = columns.includes('id') ? 'id' : null
      const keyValue = keyColumn ? row[keyColumn] : undefined
      if (keyValue !== undefined) {
        const existing = database.prepare(`SELECT 1 AS present FROM ${table} WHERE ${keyColumn} = ?`).get(String(keyValue))
        if (existing) updated += 1
        else added += 1
      }
    }
    database.prepare(statement).run(...values)
  }

  /**
   * Tags are unique by **name**, and two instances give the same tag different
   * ids — so the export's tag ids have to be mapped onto the local ones before
   * its links can be written. The export's tags are added; a tag that is already
   * here keeps its local id, and the export's links are repointed at it.
   */
  const localTagIdByExportId = new Map<string, string>()

  const mergeTags = (deletedTagIds: ReadonlySet<string>): void => {
    const tagRows = Array.isArray(tables.tag) ? tables.tag! : []
    for (const row of tagRows) {
      const exportId = String(row.id ?? '')
      const name = String(row.name ?? '')
      if (exportId === '' || name === '') continue
      const existing = database
        .prepare('SELECT id, name FROM tag WHERE name = ? COLLATE NOCASE')
        .get(name) as Row | undefined
      if (existing) {
        localTagIdByExportId.set(exportId, String(existing.id))
        continue
      }
      if (deletedTagIds.has(exportId)) {
        skipped += 1
        continue
      }
      const newId = randomUUID()
      database
        .prepare('INSERT INTO tag (id, name, created_at) VALUES (?, ?, ?)')
        .run(newId, name, (row.created_at as string) ?? new Date().toISOString())
      localTagIdByExportId.set(exportId, newId)
    }
  }

  database.exec('BEGIN')
  try {
    if (mode === 'replace') {
      for (const table of DELETE_ORDER) database.prepare(`DELETE FROM ${table}`).run()
      // A restore reproduces a known state; the tombstones are not part of it.
      clearTombstones(database)
    } else {
      // A merge may not bring back what was deleted here, nor anything hanging
      // off it.
      for (const [table, entityType] of Object.entries(TOMBSTONE_TYPES)) {
        const ids = deletedIds(database, entityType)
        if (ids.size > 0) skippedIds.set(table, ids)
      }
      for (const entityType of CHILD_TOMBSTONE_TYPES) {
        const ids = deletedIds(database, entityType)
        if (ids.size > 0) skippedIds.set(entityType, ids)
      }
      mergeTags(deletedIds(database, 'tag'))
    }

    for (const table of INSERT_ORDER) {
      const rows = Array.isArray(tables[table]) ? tables[table]! : []
      let written = 0
      for (const row of rows) {
        if (mode === 'merge') {
          // A tombstoned record, and anything that hangs off it, stays deleted.
          const tombstoned = skippedIds.get(table)
          const id = table === 'tag_link' ? undefined : row.id
          if (tombstoned && id !== undefined && tombstoned.has(String(id))) {
            skipped += 1
            continue
          }
          if (hasSkippedRequiredParent(table, row)) {
            rememberSkipped(table, row)
            skipped += 1
            continue
          }
          clearSkippedOptionalParents(table, row)
        }
        // The tags were merged by name; their links point at the local ids.
        if (mode === 'merge' && table === 'tag') {
          if (localTagIdByExportId.has(String(row.id))) written += 1
          continue
        }
        if (mode === 'merge' && table === 'tag_link') {
          const mapped = localTagIdByExportId.get(String(row.tag_id))
          // A tag link has no foreign key to the record it names, so the tombstone
          // check above cannot see it. Without this, a merge would re-link a
          // record deleted here: the record stays gone but the tag reads as used.
          const targetTable = TABLE_FOR_ENTITY_TYPE[String(row.entity_type)]
          const targetId = String(row.entity_id ?? '')
          const targetExists =
            targetTable !== undefined &&
            targetId !== '' &&
            database.prepare(`SELECT 1 AS present FROM ${targetTable} WHERE id = ?`).get(targetId) !== undefined
          if (mapped && targetExists) {
            insert(table, { ...row, tag_id: mapped })
            written += 1
          }
          continue
        }
        insert(table, row)
        written += 1
      }
      counts[table] = written
    }

    // An export from before the cuts migration has no `fabric_cut` table: the
    // fabric rows still carry their lengths and prices. Backfill one cut per
    // fabric exactly as the migration did, and point every legacy
    // `project_fabric` allocation at the cut its fabric became.
    if (!Array.isArray(tables.fabric_cut)) {
      const cutIdByFabric = new Map<string, string>()
      const fabricRows = Array.isArray(tables.fabric) ? tables.fabric! : []
      let cutCount = 0
      for (const fabricRow of fabricRows) {
        const cut: Row = {
          id: randomUUID(),
          fabric_id: fabricRow.id,
          position: 0,
          length_mm: fabricRow.length_mm ?? null,
          original_length_mm: fabricRow.original_length_mm ?? null,
          cost_minor: fabricRow.cost_minor ?? null,
          currency: fabricRow.currency ?? null,
          acquired_on: fabricRow.acquired_on ?? null,
          created_at: fabricRow.created_at,
          updated_at: fabricRow.updated_at,
        }
        // A fabric deleted here stays deleted, so it gets no backfilled cut.
        if (skipRow('fabric_cut', cut)) continue
        cutIdByFabric.set(String(fabricRow.id), String(cut.id))
        insert('fabric_cut', cut)
        cutCount += 1
      }
      counts.fabric_cut = cutCount
      const legacyAllocations = Array.isArray(tables.project_fabric) ? tables.project_fabric! : []
      let allocationCount = 0
      for (const row of legacyAllocations) {
        const cutId = cutIdByFabric.get(String(row.fabric_id))
        if (!cutId) {
          skipped += 1
          continue
        }
        const allocation: Row = { project_id: row.project_id, cut_id: cutId, length_mm_used: row.length_mm_used ?? null }
        if (skipRow('project_cut', allocation)) continue
        insert('project_cut', allocation)
        allocationCount += 1
      }
      counts.project_cut = allocationCount
    }

    // Photos: the metadata comes from the JSON, the bytes from the zip entries.
    // An export from before the shared photo table kept rows under
    // `fabric_photo`; those become `entity_type = 'fabric'` rows here.
    const legacyPhotoRows = Array.isArray(tables.fabric_photo) ? tables.fabric_photo! : []
    const photoRows: Row[] = Array.isArray(tables.photo)
      ? tables.photo!
      : legacyPhotoRows.map((row) => ({ ...row, entity_type: 'fabric', entity_id: row.fabric_id }))
    for (const row of photoRows) {
      if (skipRow('photo', row)) continue
      const file = typeof row.file === 'string' ? entries.get(row.file) : undefined
      if (!file) continue
      const withBytes: Row = { ...row, bytes: file }
      delete withBytes.file
      delete withBytes.fabric_id
      insert('photo', withBytes)
      photoCount += 1
    }
    counts.photo = photoCount

    // Swatches point at the photo they were read from, so they come after the
    // photo rows exist; an export without them (before migration 15) has none.
    const swatchRows = Array.isArray(tables.fabric_swatch) ? tables.fabric_swatch! : []
    let swatchCount = 0
    for (const row of swatchRows) {
      if (skipRow('fabric_swatch', row)) continue
      insert('fabric_swatch', row)
      swatchCount += 1
    }
    counts.fabric_swatch = swatchCount

    // Pattern files: metadata from the JSON, PDF and thumbnail bytes from their
    // entries. A row without its PDF entry is skipped rather than half-written.
    const patternFileRows = Array.isArray(tables.pattern_file) ? tables.pattern_file! : []
    for (const row of patternFileRows) {
      if (skipRow('pattern_file', row)) continue
      const file = typeof row.file === 'string' ? entries.get(row.file) : undefined
      if (!file) continue
      const thumbnail =
        typeof row.thumbnail_file === 'string' ? entries.get(row.thumbnail_file) : undefined
      const withBytes: Row = { ...row, pdf_bytes: file, thumbnail_bytes: thumbnail ?? null }
      delete withBytes.file
      delete withBytes.thumbnail_file
      insert('pattern_file', withBytes)
      patternFileCount += 1
    }
    counts.pattern_file = patternFileCount

    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    // A foreign-key failure here means the export is inconsistent, not that the
    // instance is broken: nothing was written.
    if (error instanceof RecordValidationError) throw error
    throw new RecordValidationError(`That export could not be restored: ${error instanceof Error ? error.message : 'unknown error'}`)
  }

  return { tables: counts, photoCount, patternFileCount, mode, added, updated, skipped }
}

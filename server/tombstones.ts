import type { Database } from './database'

/**
 * What has been deleted on this instance.
 *
 * A **merge** adds what an export has without discarding what is here — but a
 * record you deleted should stay deleted, or a merge would quietly bring it
 * back (v2-plan §10). Nothing in the export says "this was deleted"; only this
 * instance knows, so the deletions are recorded here.
 *
 * The table is **local state**, like the audit log: it is never exported, and a
 * full restore (replace) clears it — a restore reproduces a known state, and a
 * tombstone is not part of that state.
 */

type Row = Record<string, unknown>

export type TombstonedType =
  | 'fabric'
  | 'fabric_cut'
  | 'fabric_swatch'
  | 'pattern'
  | 'pattern_file'
  | 'pattern_view'
  | 'pattern_requirement'
  | 'pattern_step'
  | 'notion'
  | 'thread'
  | 'tool'
  | 'project'
  | 'photo'
  | 'tag'

export function rememberDeletion(database: Database, entityType: TombstonedType, id: string, nowIso: string): void {
  database
    .prepare(
      `INSERT INTO deleted_record (entity_type, id, deleted_at) VALUES (?, ?, ?)
         ON CONFLICT(entity_type, id) DO UPDATE SET deleted_at = excluded.deleted_at`,
    )
    .run(entityType, id, nowIso)
}

export function isDeleted(database: Database, entityType: string, id: string): boolean {
  const row = database
    .prepare('SELECT 1 AS present FROM deleted_record WHERE entity_type = ? AND id = ?')
    .get(entityType, id) as Row | undefined
  return row !== undefined
}

/** Every tombstoned id of a kind, for the merge reader's skip check. */
export function deletedIds(database: Database, entityType: string): Set<string> {
  const rows = database
    .prepare('SELECT id FROM deleted_record WHERE entity_type = ?')
    .all(entityType) as Row[]
  return new Set(rows.map((row) => String(row.id)))
}

/** A restore replaces the state, tombstones included. */
export function clearTombstones(database: Database): void {
  database.prepare('DELETE FROM deleted_record').run()
}

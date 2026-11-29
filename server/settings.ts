import type { Database } from './database'

/**
 * The instance's own settings (v2-plan §20).
 *
 * A key/value table, so a setting can be turned on and off from the app and
 * remembered. **The model key is not one of them**: a key is a credential, and a
 * credential in the database is a credential in every backup and every export.
 * That one is read from the environment or a `0600` file (see `ai.ts`).
 */

type Row = Record<string, unknown>

export function readSetting(database: Database, key: string): string | null {
  const row = database.prepare('SELECT value FROM app_setting WHERE key = ?').get(key) as Row | undefined
  return row ? String(row.value) : null
}

export function writeSetting(database: Database, key: string, value: string | null): void {
  if (value === null) {
    database.prepare('DELETE FROM app_setting WHERE key = ?').run(key)
    return
  }
  database
    .prepare(
      `INSERT INTO app_setting (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value)
}

/** Every setting, for the ones that are safe to show (never a credential). */
export function readSettings(database: Database): Record<string, string> {
  const rows = database.prepare('SELECT key, value FROM app_setting').all() as Row[]
  return Object.fromEntries(rows.map((row) => [String(row.key), String(row.value)]))
}

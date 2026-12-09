import { mkdirSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * Schema, applied in order. Each entry is one migration; `PRAGMA user_version`
 * says how many have run. Plaintext throughout — see docs/adr/0001.
 *
 * 1 — fabric (+ FTS5).  2 — pattern, views, requirements, notion (+ FTS5).
 * 3 — thread, tool (+ FTS5).  4 — project and its allocations.
 * 5 — account and audit_log.  6 — fabric photos.  7 — tags.
 * 8 — pattern files (the owned PDF and its thumbnail).
 * 9 — photos on every record: `fabric_photo` becomes `photo`, keyed by
 *     entity type + id; the existing rows are copied byte-for-byte as
 *     `entity_type = 'fabric'`.
 * 10 — search reaches the small records: notion and project join the FTS set.
 * 11 — provenance on a fabric: `artist` (who designed the print) and
 *     `repurchase_url` (where this came from). `artist` is searchable, which
 *     means rebuilding `fabric_fts` — external-content FTS5 cannot be altered
 *     in place, so the triggers are rewritten and the index repopulated.
 *     `repurchase_url` stays out of the index: it is a link, not a question.
 * 12 — cuts: a fabric is the cloth and holds one or more `fabric_cut` rows,
 *     each with its own length, remaining length, price and acquisition date.
 *     The fabric's totals become derived (a SUM over cuts), and a project
 *     names the cut it took: `project_fabric` becomes `project_cut`. The
 *     backfill gives every existing fabric exactly one cut carrying the values
 *     its row held, and every existing allocation points at that cut.
 * 13 — wash state on a cut: `length_pre_wash_mm` (the cloth as it measured
 *     before its first wash), `length_post_wash_mm` (as it measures after) and
 *     `washed_on`. No backfill: an existing cut has no wash record, and
 *     inventing one would be a measurement nobody took. `length_mm` stays the
 *     remaining length and is post-wash by definition.
 * 14 — `deleted_record`: what this instance has deleted, so a merge cannot
 *     bring a record back. Local state, never exported; a full restore clears
 *     it (v2-plan §10).
 * 15 — `app_setting`: the instance's own settings, including the off switch
 *     for assisted parsing. The model's API key is deliberately not here — it
 *     is read from the environment or a `0600` file (v2-plan §20).
 * 16 — white balance on a photo: three channel gains, applied at render. The
 *     bytes are never rewritten, so the original stays the evidence and undo is
 *     free (v2-plan §21).
 * 15 — colour swatches: a strip of hex keys per fabric, and a `role` on a
 *     photo (`photo` | `swatch`) so a photo *of a colour* is distinguished from
 *     cloth in the world. Deliberately two different `role` columns: `photo.role`
 *     is what the picture is of, `fabric.role` is what the cloth is for.
 * 14 — a role on fabric: `garment | lining | interfacing | interlining |
 *     canvas | backing | muslin | other`, default `garment`. The same
 *     vocabulary replaces `pattern_requirement.role`, whose `main` is renamed
 *     to `garment` here, so "interfacing" means one thing in both places. The
 *     role is a filter, not a search field, so `fabric_fts` is untouched.
 * 17 — a pattern owns a list of PDFs, not one: `pattern_file` is rebuilt
 *     without `UNIQUE(pattern_id)`, preserving every existing row.
 * 18 — `pattern_step`: an ordered instructions list per pattern.
 */
/** Exported for the migration tests: they build an older schema and step it forward. */
export const MIGRATIONS: string[] = [
  `CREATE TABLE fabric (
     id                 TEXT PRIMARY KEY,
     name               TEXT NOT NULL,
     fibre              TEXT,
     weight             TEXT,
     length_mm          INTEGER,
     width_mm           INTEGER,
     original_length_mm INTEGER,
     colour             TEXT,
     print_type         TEXT,
     source             TEXT,
     cost_minor         INTEGER,
     currency           TEXT,
     acquired_on        TEXT,
     location           TEXT,
     care               TEXT,
     notes              TEXT,
     created_at         TEXT NOT NULL,
     updated_at         TEXT NOT NULL
   );
   CREATE INDEX fabric_fibre_idx ON fabric(fibre);
   CREATE INDEX fabric_location_idx ON fabric(location);

   -- External-content FTS5: the index mirrors the table; triggers keep it current.
   CREATE VIRTUAL TABLE fabric_fts USING fts5(
     name, fibre, colour, print_type, location, notes,
     content='fabric', content_rowid='rowid'
   );
   CREATE TRIGGER fabric_after_insert AFTER INSERT ON fabric BEGIN
     INSERT INTO fabric_fts(rowid, name, fibre, colour, print_type, location, notes)
     VALUES (new.rowid, new.name, new.fibre, new.colour, new.print_type, new.location, new.notes);
   END;
   CREATE TRIGGER fabric_after_delete AFTER DELETE ON fabric BEGIN
     INSERT INTO fabric_fts(fabric_fts, rowid, name, fibre, colour, print_type, location, notes)
     VALUES ('delete', old.rowid, old.name, old.fibre, old.colour, old.print_type, old.location, old.notes);
   END;
   CREATE TRIGGER fabric_after_update AFTER UPDATE ON fabric BEGIN
     INSERT INTO fabric_fts(fabric_fts, rowid, name, fibre, colour, print_type, location, notes)
     VALUES ('delete', old.rowid, old.name, old.fibre, old.colour, old.print_type, old.location, old.notes);
     INSERT INTO fabric_fts(rowid, name, fibre, colour, print_type, location, notes)
     VALUES (new.rowid, new.name, new.fibre, new.colour, new.print_type, new.location, new.notes);
   END;`,

  `CREATE TABLE pattern (
     id             TEXT PRIMARY KEY,
     name           TEXT NOT NULL,
     brand          TEXT,
     number         TEXT,
     format         TEXT,
     size_min       TEXT,
     size_max       TEXT,
     difficulty     TEXT,
     category       TEXT,
     source         TEXT,
     year           INTEGER,
     tried_and_true INTEGER NOT NULL DEFAULT 0,
     link_url       TEXT,
     notes          TEXT,
     created_at     TEXT NOT NULL,
     updated_at     TEXT NOT NULL
   );
   CREATE INDEX pattern_brand_idx ON pattern(brand);
   CREATE INDEX pattern_category_idx ON pattern(category);

   CREATE TABLE pattern_view (
     id          TEXT PRIMARY KEY,
     pattern_id  TEXT NOT NULL REFERENCES pattern(id) ON DELETE CASCADE,
     label       TEXT NOT NULL,
     description TEXT,
     position    INTEGER NOT NULL
   );
   CREATE INDEX pattern_view_pattern_idx ON pattern_view(pattern_id);

   CREATE TABLE pattern_requirement (
     id              TEXT PRIMARY KEY,
     pattern_view_id TEXT NOT NULL REFERENCES pattern_view(id) ON DELETE CASCADE,
     role            TEXT NOT NULL,
     fabric_width_mm INTEGER,
     length_mm       INTEGER,
     note            TEXT
   );
   CREATE INDEX pattern_requirement_view_idx ON pattern_requirement(pattern_view_id);

   CREATE TABLE notion (
     id         TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     kind       TEXT,
     colour     TEXT,
     spec       TEXT,
     quantity   REAL,
     unit       TEXT,
     location   TEXT,
     notes      TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX notion_kind_idx ON notion(kind);

   CREATE VIRTUAL TABLE pattern_fts USING fts5(
     brand, number, name, category, notes,
     content='pattern', content_rowid='rowid'
   );
   CREATE TRIGGER pattern_after_insert AFTER INSERT ON pattern BEGIN
     INSERT INTO pattern_fts(rowid, brand, number, name, category, notes)
     VALUES (new.rowid, new.brand, new.number, new.name, new.category, new.notes);
   END;
   CREATE TRIGGER pattern_after_delete AFTER DELETE ON pattern BEGIN
     INSERT INTO pattern_fts(pattern_fts, rowid, brand, number, name, category, notes)
     VALUES ('delete', old.rowid, old.brand, old.number, old.name, old.category, old.notes);
   END;
   CREATE TRIGGER pattern_after_update AFTER UPDATE ON pattern BEGIN
     INSERT INTO pattern_fts(pattern_fts, rowid, brand, number, name, category, notes)
     VALUES ('delete', old.rowid, old.brand, old.number, old.name, old.category, old.notes);
     INSERT INTO pattern_fts(rowid, brand, number, name, category, notes)
     VALUES (new.rowid, new.brand, new.number, new.name, new.category, new.notes);
   END;`,

  `CREATE TABLE thread (
     id                TEXT PRIMARY KEY,
     name              TEXT NOT NULL,
     brand             TEXT,
     colour            TEXT,
     colour_code       TEXT,
     fibre             TEXT,
     weight            TEXT,
     spools            INTEGER,
     length_m          INTEGER,
     original_length_m INTEGER,
     needle_size       TEXT,
     location          TEXT,
     source            TEXT,
     cost_minor        INTEGER,
     currency          TEXT,
     acquired_on       TEXT,
     notes             TEXT,
     created_at        TEXT NOT NULL,
     updated_at        TEXT NOT NULL
   );
   CREATE INDEX thread_colour_idx ON thread(colour);
   CREATE INDEX thread_fibre_idx ON thread(fibre);
   CREATE VIRTUAL TABLE thread_fts USING fts5(
     brand, name, colour, colour_code, fibre, notes,
     content='thread', content_rowid='rowid'
   );
   CREATE TRIGGER thread_after_insert AFTER INSERT ON thread BEGIN
     INSERT INTO thread_fts(rowid, brand, name, colour, colour_code, fibre, notes)
     VALUES (new.rowid, new.brand, new.name, new.colour, new.colour_code, new.fibre, new.notes);
   END;
   CREATE TRIGGER thread_after_delete AFTER DELETE ON thread BEGIN
     INSERT INTO thread_fts(thread_fts, rowid, brand, name, colour, colour_code, fibre, notes)
     VALUES ('delete', old.rowid, old.brand, old.name, old.colour, old.colour_code, old.fibre, old.notes);
   END;
   CREATE TRIGGER thread_after_update AFTER UPDATE ON thread BEGIN
     INSERT INTO thread_fts(thread_fts, rowid, brand, name, colour, colour_code, fibre, notes)
     VALUES ('delete', old.rowid, old.brand, old.name, old.colour, old.colour_code, old.fibre, old.notes);
     INSERT INTO thread_fts(rowid, brand, name, colour, colour_code, fibre, notes)
     VALUES (new.rowid, new.brand, new.name, new.colour, new.colour_code, new.fibre, new.notes);
   END;

   CREATE TABLE tool (
     id              TEXT PRIMARY KEY,
     name            TEXT NOT NULL,
     category        TEXT,
     brand           TEXT,
     spec            TEXT,
     quantity        INTEGER,
     location        TEXT,
     needs_attention INTEGER NOT NULL DEFAULT 0,
     acquired_on     TEXT,
     cost_minor      INTEGER,
     currency        TEXT,
     notes           TEXT,
     created_at      TEXT NOT NULL,
     updated_at      TEXT NOT NULL
   );
   CREATE INDEX tool_category_idx ON tool(category);
   CREATE VIRTUAL TABLE tool_fts USING fts5(
     name, brand, category, spec, notes,
     content='tool', content_rowid='rowid'
   );
   CREATE TRIGGER tool_after_insert AFTER INSERT ON tool BEGIN
     INSERT INTO tool_fts(rowid, name, brand, category, spec, notes)
     VALUES (new.rowid, new.name, new.brand, new.category, new.spec, new.notes);
   END;
   CREATE TRIGGER tool_after_delete AFTER DELETE ON tool BEGIN
     INSERT INTO tool_fts(tool_fts, rowid, name, brand, category, spec, notes)
     VALUES ('delete', old.rowid, old.name, old.brand, old.category, old.spec, old.notes);
   END;
   CREATE TRIGGER tool_after_update AFTER UPDATE ON tool BEGIN
     INSERT INTO tool_fts(tool_fts, rowid, name, brand, category, spec, notes)
     VALUES ('delete', old.rowid, old.name, old.brand, old.category, old.spec, old.notes);
     INSERT INTO tool_fts(rowid, name, brand, category, spec, notes)
     VALUES (new.rowid, new.name, new.brand, new.category, new.spec, new.notes);
   END;`,

  `CREATE TABLE project (
     id              TEXT PRIMARY KEY,
     title           TEXT NOT NULL,
     pattern_view_id TEXT REFERENCES pattern_view(id) ON DELETE SET NULL,
     status          TEXT NOT NULL DEFAULT 'planned',
     consumed        INTEGER NOT NULL DEFAULT 0,
     started_on      TEXT,
     finished_on     TEXT,
     notes           TEXT,
     created_at      TEXT NOT NULL,
     updated_at      TEXT NOT NULL
   );
   CREATE INDEX project_status_idx ON project(status);
   CREATE INDEX project_view_idx ON project(pattern_view_id);

   CREATE TABLE project_fabric (
     project_id     TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
     fabric_id      TEXT NOT NULL REFERENCES fabric(id) ON DELETE CASCADE,
     length_mm_used INTEGER,
     PRIMARY KEY (project_id, fabric_id)
   );
   CREATE TABLE project_thread (
     project_id    TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
     thread_id     TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
     length_m_used INTEGER,
     PRIMARY KEY (project_id, thread_id)
   );
   CREATE TABLE project_notion (
     project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
     notion_id    TEXT NOT NULL REFERENCES notion(id) ON DELETE CASCADE,
     quantity_used REAL,
     PRIMARY KEY (project_id, notion_id)
   );`,

  `CREATE TABLE account (
     singleton_id              INTEGER PRIMARY KEY CHECK (singleton_id = 1),
     created_at                TEXT NOT NULL,
     scrypt_n                  INTEGER NOT NULL,
     scrypt_r                  INTEGER NOT NULL,
     scrypt_p                  INTEGER NOT NULL,
     passphrase_salt           BLOB NOT NULL,
     passphrase_hash           BLOB NOT NULL,
     totp_secret               TEXT,
     totp_last_accepted_counter INTEGER
   );

   CREATE TABLE audit_log (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     at         TEXT NOT NULL,
     event      TEXT NOT NULL,
     ip_address TEXT NOT NULL,
     user_agent TEXT NOT NULL
   );`,

  `CREATE TABLE fabric_photo (
     id           TEXT PRIMARY KEY,
     fabric_id    TEXT NOT NULL REFERENCES fabric(id) ON DELETE CASCADE,
     position     INTEGER NOT NULL,
     content_type TEXT NOT NULL,
     bytes        BLOB NOT NULL,
     width_px     INTEGER,
     height_px    INTEGER,
     created_at   TEXT NOT NULL
   );
   CREATE INDEX fabric_photo_fabric_idx ON fabric_photo(fabric_id, position);`,

  `CREATE TABLE tag (
     id         TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   -- Names are unique case-insensitively: 'Linen' and 'linen' are one tag.
   CREATE UNIQUE INDEX tag_name_unique ON tag(name COLLATE NOCASE);

   CREATE TABLE tag_link (
     tag_id      TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
     entity_type TEXT NOT NULL,
     entity_id   TEXT NOT NULL,
     PRIMARY KEY (tag_id, entity_type, entity_id)
   );
   CREATE INDEX tag_link_entity_idx ON tag_link(entity_type, entity_id);`,

   // One owned PDF per pattern. The bytes are a row for the same reason photos
   // are: one database file is the whole record, and a backup is one copy.
   // The thumbnail is rendered client-side (docs/technical-design.md §7).
   `CREATE TABLE pattern_file (
      id                     TEXT PRIMARY KEY,
      pattern_id             TEXT NOT NULL UNIQUE REFERENCES pattern(id) ON DELETE CASCADE,
      filename               TEXT NOT NULL,
      content_type           TEXT NOT NULL,
      page_count             INTEGER,
      pdf_bytes              BLOB NOT NULL,
      thumbnail_content_type TEXT,
      thumbnail_bytes        BLOB,
      thumbnail_width_px     INTEGER,
      thumbnail_height_px    INTEGER,
      created_at             TEXT NOT NULL,
      updated_at             TEXT NOT NULL
    );`,

   // Photos on every record. `entity_id` cannot carry a foreign key to six
   // tables at once, so the repositories delete a record's photos explicitly —
   // the cascade the old fabric_photo FK provided is now a deliberate step.
   `CREATE TABLE photo (
      id           TEXT PRIMARY KEY,
      entity_type  TEXT NOT NULL,
      entity_id    TEXT NOT NULL,
      position     INTEGER NOT NULL,
      content_type TEXT NOT NULL,
      bytes        BLOB NOT NULL,
      width_px     INTEGER,
      height_px    INTEGER,
      created_at   TEXT NOT NULL
    );
    CREATE INDEX photo_entity_idx ON photo(entity_type, entity_id, position);

    INSERT INTO photo (id, entity_type, entity_id, position, content_type, bytes, width_px, height_px, created_at)
      SELECT id, 'fabric', fabric_id, position, content_type, bytes, width_px, height_px, created_at
        FROM fabric_photo;
    DROP TABLE fabric_photo;`,

   // The stash you most need to search is the one holding the most small
   // records, and notions are exactly that. Projects too — returned last, and
   // labelled clearly, because a project is about what you did, not what you
   // have. External-content FTS5, trigger-fed, like the other four.
   `CREATE VIRTUAL TABLE notion_fts USING fts5(
      name, colour, spec, location, notes,
      content='notion', content_rowid='rowid'
    );
    CREATE TRIGGER notion_after_insert AFTER INSERT ON notion BEGIN
      INSERT INTO notion_fts(rowid, name, colour, spec, location, notes)
      VALUES (new.rowid, new.name, new.colour, new.spec, new.location, new.notes);
    END;
    CREATE TRIGGER notion_after_delete AFTER DELETE ON notion BEGIN
      INSERT INTO notion_fts(notion_fts, rowid, name, colour, spec, location, notes)
      VALUES ('delete', old.rowid, old.name, old.colour, old.spec, old.location, old.notes);
    END;
    CREATE TRIGGER notion_after_update AFTER UPDATE ON notion BEGIN
      INSERT INTO notion_fts(notion_fts, rowid, name, colour, spec, location, notes)
      VALUES ('delete', old.rowid, old.name, old.colour, old.spec, old.location, old.notes);
      INSERT INTO notion_fts(rowid, name, colour, spec, location, notes)
      VALUES (new.rowid, new.name, new.colour, new.spec, new.location, new.notes);
    END;

    CREATE VIRTUAL TABLE project_fts USING fts5(
      title, notes,
      content='project', content_rowid='rowid'
    );
    CREATE TRIGGER project_after_insert AFTER INSERT ON project BEGIN
      INSERT INTO project_fts(rowid, title, notes)
      VALUES (new.rowid, new.title, new.notes);
    END;
    CREATE TRIGGER project_after_delete AFTER DELETE ON project BEGIN
      INSERT INTO project_fts(project_fts, rowid, title, notes)
      VALUES ('delete', old.rowid, old.title, old.notes);
    END;
    CREATE TRIGGER project_after_update AFTER UPDATE ON project BEGIN
      INSERT INTO project_fts(project_fts, rowid, title, notes)
      VALUES ('delete', old.rowid, old.title, old.notes);
      INSERT INTO project_fts(rowid, title, notes)
      VALUES (new.rowid, new.title, new.notes);
    END;

    -- Existing rows index now; the triggers only keep it current from here.
    INSERT INTO notion_fts(rowid, name, colour, spec, location, notes)
      SELECT rowid, name, colour, spec, location, notes FROM notion;
    INSERT INTO project_fts(rowid, title, notes)
      SELECT rowid, title, notes FROM project;`,

   `ALTER TABLE fabric ADD COLUMN repurchase_url TEXT;
    ALTER TABLE fabric ADD COLUMN artist TEXT;

    -- 'artist' is searchable, and external-content FTS5 cannot be altered in
    -- place: the triggers are rewritten and the index repopulated from the
    -- table, so nothing is lost and no reindex step is asked of the operator.
    DROP TRIGGER fabric_after_insert;
    DROP TRIGGER fabric_after_delete;
    DROP TRIGGER fabric_after_update;
    DROP TABLE fabric_fts;
    CREATE VIRTUAL TABLE fabric_fts USING fts5(
      name, fibre, colour, print_type, location, notes, artist,
      content='fabric', content_rowid='rowid'
    );
    CREATE TRIGGER fabric_after_insert AFTER INSERT ON fabric BEGIN
      INSERT INTO fabric_fts(rowid, name, fibre, colour, print_type, location, notes, artist)
      VALUES (new.rowid, new.name, new.fibre, new.colour, new.print_type, new.location, new.notes, new.artist);
    END;
    CREATE TRIGGER fabric_after_delete AFTER DELETE ON fabric BEGIN
      INSERT INTO fabric_fts(fabric_fts, rowid, name, fibre, colour, print_type, location, notes, artist)
      VALUES ('delete', old.rowid, old.name, old.fibre, old.colour, old.print_type, old.location, old.notes, old.artist);
    END;
    CREATE TRIGGER fabric_after_update AFTER UPDATE ON fabric BEGIN
      INSERT INTO fabric_fts(fabric_fts, rowid, name, fibre, colour, print_type, location, notes, artist)
      VALUES ('delete', old.rowid, old.name, old.fibre, old.colour, old.print_type, old.location, old.notes, old.artist);
      INSERT INTO fabric_fts(rowid, name, fibre, colour, print_type, location, notes, artist)
      VALUES (new.rowid, new.name, new.fibre, new.colour, new.print_type, new.location, new.notes, new.artist);
    END;
    INSERT INTO fabric_fts(rowid, name, fibre, colour, print_type, location, notes, artist)
      SELECT rowid, name, fibre, colour, print_type, location, notes, artist FROM fabric;`,

   // Cuts. The fabric is the cloth; the cut is the physical piece. One backfill
   // cut per fabric carries the values the fabric row held — a stash that never
   // split a bolt reads exactly as it did. `project_cut` replaces
   // `project_fabric`: a project now names the cut it took, and every existing
   // allocation points at the one cut its fabric got in the backfill. The
   // fabric's own length/price columns are dropped rather than kept as a
   // second truth — every total is a SUM over cuts from here on.
   `CREATE TABLE fabric_cut (
      id                 TEXT PRIMARY KEY,
      fabric_id          TEXT NOT NULL REFERENCES fabric(id) ON DELETE CASCADE,
      position           INTEGER NOT NULL,
      length_mm          INTEGER,
      original_length_mm INTEGER,
      cost_minor         INTEGER,
      currency           TEXT,
      acquired_on        TEXT,
      created_at         TEXT NOT NULL,
      updated_at         TEXT NOT NULL
    );
    CREATE INDEX fabric_cut_fabric_idx ON fabric_cut(fabric_id, position);

    INSERT INTO fabric_cut (id, fabric_id, position, length_mm, original_length_mm,
                            cost_minor, currency, acquired_on, created_at, updated_at)
      SELECT lower(hex(randomblob(16))), id, 0, length_mm, original_length_mm,
             cost_minor, currency, acquired_on, created_at, updated_at
        FROM fabric;

    CREATE TABLE project_cut (
      project_id     TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      cut_id         TEXT NOT NULL REFERENCES fabric_cut(id) ON DELETE CASCADE,
      length_mm_used INTEGER,
      PRIMARY KEY (project_id, cut_id)
    );
    INSERT INTO project_cut (project_id, cut_id, length_mm_used)
      SELECT pf.project_id, fc.id, pf.length_mm_used
        FROM project_fabric pf
        JOIN fabric_cut fc ON fc.fabric_id = pf.fabric_id;
    DROP TABLE project_fabric;

    ALTER TABLE fabric DROP COLUMN length_mm;
    ALTER TABLE fabric DROP COLUMN original_length_mm;
    ALTER TABLE fabric DROP COLUMN cost_minor;
    ALTER TABLE fabric DROP COLUMN currency;
    ALTER TABLE fabric DROP COLUMN acquired_on;`,

   // Shrinkage, recorded on the piece. Linen and cotton shrink, and one number
   // cannot be right both before and after the wash: the shortfall inherits
   // whichever it was. These columns hold both measurements and the day; the
   // remaining length stays post-wash by definition.
   //
   // No backfill. An existing cut has no wash record, and filling `washed_on`
   // would be inventing the day someone washed their cloth; null means "no wash
   // recorded", which the screen says in those words.
   `ALTER TABLE fabric_cut ADD COLUMN length_pre_wash_mm INTEGER;
    ALTER TABLE fabric_cut ADD COLUMN length_post_wash_mm INTEGER;
    ALTER TABLE fabric_cut ADD COLUMN washed_on TEXT;`,

   // What the cloth is for. One vocabulary with pattern_requirement.role: the
   // requirement's `main` becomes `garment`, so a lining is a lining whether it
   // is on the shelf or asked for by a pattern. Existing fabric is the main
   // cloth until someone says otherwise.
   `ALTER TABLE fabric ADD COLUMN role TEXT NOT NULL DEFAULT 'garment';
    UPDATE pattern_requirement SET role = 'garment' WHERE role = 'main';`,

   // The colours the cloth actually is, as keys a filter can use. `photo.role`
   // is what the picture is *of* — a swatch is a flat patch of colour — and is
   // not the same thing as `fabric.role`, which is what the cloth is for.
   `ALTER TABLE photo ADD COLUMN role TEXT NOT NULL DEFAULT 'photo';

    CREATE TABLE fabric_swatch (
      id              TEXT PRIMARY KEY,
      fabric_id       TEXT NOT NULL REFERENCES fabric(id) ON DELETE CASCADE,
      position        INTEGER NOT NULL,
      hex             TEXT NOT NULL,
      name            TEXT,
      source_photo_id TEXT REFERENCES photo(id) ON DELETE SET NULL,
      created_at      TEXT NOT NULL
    );
    CREATE INDEX fabric_swatch_fabric_idx ON fabric_swatch(fabric_id, position);`,

   // Three multipliers, not new bytes. `1` is no correction; the renderer skips
   // the filter entirely for those, so a photo nobody has corrected costs
   // nothing.
   `ALTER TABLE photo ADD COLUMN wb_red REAL NOT NULL DEFAULT 1;
    ALTER TABLE photo ADD COLUMN wb_green REAL NOT NULL DEFAULT 1;
    ALTER TABLE photo ADD COLUMN wb_blue REAL NOT NULL DEFAULT 1;`,

   // What this instance has deleted. A merge adds what an export has without
   // discarding what is here, but a record you deleted stays deleted — and
   // nothing in the export says so, so the instance has to remember (v2-plan §10).
   `CREATE TABLE deleted_record (
      entity_type TEXT NOT NULL,
      id          TEXT NOT NULL,
      deleted_at  TEXT NOT NULL,
      PRIMARY KEY (entity_type, id)
    );`,

   // The instance's own settings: a key/value pair, so a setting can be turned
   // on and off from the app and remembered. The model's API key is **not** one
   // of them: a credential in the database is a credential in every backup and
   // every export (v2-plan §20).
   `CREATE TABLE app_setting (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );`,

   // A pattern is not one file. A pattern often ships as body + lining, or A0
   // plus tiled A4, or instructions plus pattern — so `pattern_file` loses its
   // `UNIQUE(pattern_id)` and becomes a list. SQLite cannot drop a constraint in
   // place, so the table is rebuilt and every existing row is copied across; a
   // pattern that had one PDF still has exactly that one.
   `CREATE TABLE pattern_file_many (
      id                     TEXT PRIMARY KEY,
      pattern_id             TEXT NOT NULL REFERENCES pattern(id) ON DELETE CASCADE,
      filename               TEXT NOT NULL,
      content_type           TEXT NOT NULL,
      page_count             INTEGER,
      pdf_bytes              BLOB NOT NULL,
      thumbnail_content_type TEXT,
      thumbnail_bytes        BLOB,
      thumbnail_width_px     INTEGER,
      thumbnail_height_px    INTEGER,
      created_at             TEXT NOT NULL,
      updated_at             TEXT NOT NULL
    );
    INSERT INTO pattern_file_many (id, pattern_id, filename, content_type, page_count,
                                   pdf_bytes, thumbnail_content_type, thumbnail_bytes,
                                   thumbnail_width_px, thumbnail_height_px,
                                   created_at, updated_at)
      SELECT id, pattern_id, filename, content_type, page_count,
             pdf_bytes, thumbnail_content_type, thumbnail_bytes,
             thumbnail_width_px, thumbnail_height_px,
             created_at, updated_at
        FROM pattern_file;
    DROP TABLE pattern_file;
    ALTER TABLE pattern_file_many RENAME TO pattern_file;
    CREATE INDEX pattern_file_pattern_idx ON pattern_file(pattern_id, created_at);`,

   // The steps you follow. A sewing pattern is an ordered sequence, not a blob
   // of notes: each row is one step, `position` is its place, and an optional
   // `title` is the section heading it sits under (Mealie's instruction model).
   `CREATE TABLE pattern_step (
      id         TEXT PRIMARY KEY,
      pattern_id TEXT NOT NULL REFERENCES pattern(id) ON DELETE CASCADE,
      position   INTEGER NOT NULL,
      title      TEXT,
      text       TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX pattern_step_pattern_idx ON pattern_step(pattern_id, position);`,

    // Tags name their record by (entity_type, entity_id), which no foreign key
    // can cascade. Drop links left by earlier deletes, then keep every future
    // delete honest: a tag's usage count must not include a record that is gone.
    `DELETE FROM tag_link WHERE
         (entity_type = 'fabric'  AND NOT EXISTS (SELECT 1 FROM fabric  WHERE id = tag_link.entity_id))
      OR (entity_type = 'pattern' AND NOT EXISTS (SELECT 1 FROM pattern WHERE id = tag_link.entity_id))
      OR (entity_type = 'thread'  AND NOT EXISTS (SELECT 1 FROM thread  WHERE id = tag_link.entity_id))
      OR (entity_type = 'tool'    AND NOT EXISTS (SELECT 1 FROM tool    WHERE id = tag_link.entity_id))
      OR (entity_type = 'notion'  AND NOT EXISTS (SELECT 1 FROM notion  WHERE id = tag_link.entity_id))
      OR (entity_type = 'project' AND NOT EXISTS (SELECT 1 FROM project WHERE id = tag_link.entity_id));
     CREATE TRIGGER fabric_tag_links_after_delete AFTER DELETE ON fabric BEGIN
       DELETE FROM tag_link WHERE entity_type = 'fabric' AND entity_id = OLD.id;
     END;
     CREATE TRIGGER pattern_tag_links_after_delete AFTER DELETE ON pattern BEGIN
       DELETE FROM tag_link WHERE entity_type = 'pattern' AND entity_id = OLD.id;
     END;
     CREATE TRIGGER thread_tag_links_after_delete AFTER DELETE ON thread BEGIN
       DELETE FROM tag_link WHERE entity_type = 'thread' AND entity_id = OLD.id;
     END;
     CREATE TRIGGER tool_tag_links_after_delete AFTER DELETE ON tool BEGIN
       DELETE FROM tag_link WHERE entity_type = 'tool' AND entity_id = OLD.id;
     END;
     CREATE TRIGGER notion_tag_links_after_delete AFTER DELETE ON notion BEGIN
       DELETE FROM tag_link WHERE entity_type = 'notion' AND entity_id = OLD.id;
     END;
     CREATE TRIGGER project_tag_links_after_delete AFTER DELETE ON project BEGIN
       DELETE FROM tag_link WHERE entity_type = 'project' AND entity_id = OLD.id;
     END;`,
]

export type Database = DatabaseSync

export function openDatabase(databaseFilePath: string): Database {
  if (databaseFilePath !== ':memory:') {
    mkdirSync(path.dirname(databaseFilePath), { recursive: true, mode: 0o700 })
  }
  const database = new DatabaseSync(databaseFilePath)
  if (databaseFilePath !== ':memory:') {
    try {
      chmodSync(databaseFilePath, 0o600)
    } catch {
      // Non-fatal: some bind mounts do not allow chmod.
    }
  }
  database.exec('PRAGMA journal_mode = WAL;')
  database.exec('PRAGMA foreign_keys = ON;')
  database.exec('PRAGMA secure_delete = ON;')
  runMigrations(database)
  return database
}

function runMigrations(database: Database): void {
  const versionRow = database.prepare('PRAGMA user_version').get() as { user_version: number }
  let schemaVersion = versionRow.user_version
  while (schemaVersion < MIGRATIONS.length) {
    const migrationSql = MIGRATIONS[schemaVersion]!
    database.exec('BEGIN')
    try {
      database.exec(migrationSql)
      database.exec(`PRAGMA user_version = ${schemaVersion + 1}`)
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    schemaVersion += 1
  }
}

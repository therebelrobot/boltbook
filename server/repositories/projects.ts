import { randomUUID } from 'node:crypto'
import type { Database } from '../database'
import { TagsRepository } from './tags'
import { PhotoRepository } from './photos'
import { FabricRepository } from './fabrics'
import { computeShortfalls, keyOf, type AllocationClaim } from '../shortfall'
import type {
  FabricAllocation,
  NotionAllocation,
  Project,
  ProjectAllocations,
  ProjectFilters,
  ProjectInput,
  ProjectStatus,
  ShortfallLine,
  ShoppingListItem,
  ThreadAllocation,
} from '../../shared/model'
import { rememberDeletion } from '../tombstones'
import { RecordNotFoundError, RecordValidationError } from '../errors'

type Row = Record<string, unknown>

const PROJECT_COLUMNS = `id, title, pattern_view_id, status, consumed, started_on, finished_on,
  notes, created_at, updated_at`

const ACTIVE = `'planned', 'cutting', 'sewing'`

const nullableText = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))
const nullableNumber = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value))
const placeholders = (count: number): string => new Array(count).fill('?').join(', ')

function toProject(row: Row, allocations: ProjectAllocations, photos: Project['photos'], tags: string[]): Project {
  return {
    id: String(row.id),
    title: String(row.title),
    patternViewId: nullableText(row.pattern_view_id),
    status: String(row.status) as ProjectStatus,
    consumed: Number(row.consumed) === 1,
    startedOn: nullableText(row.started_on),
    finishedOn: nullableText(row.finished_on),
    notes: nullableText(row.notes),
    allocations,
    photos,
    tags,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

const emptyAllocations = (): ProjectAllocations => ({ fabrics: [], threads: [], notions: [] })

export class ProjectRepository {
  private readonly tags: TagsRepository
  private readonly photos: PhotoRepository
  private readonly fabrics: FabricRepository

  constructor(private readonly database: Database) {
    this.tags = new TagsRepository(database)
    this.photos = new PhotoRepository(database)
    this.fabrics = new FabricRepository(database)
  }

  count(): number {
    const row = this.database.prepare('SELECT COUNT(*) AS n FROM project').get() as Row
    return Number(row.n)
  }

  #allocationsFor(projectIds: string[]): Map<string, ProjectAllocations> {
    const byProject = new Map<string, ProjectAllocations>()
    for (const id of projectIds) byProject.set(id, emptyAllocations())
    if (projectIds.length === 0) return byProject

    const clause = `WHERE project_id IN (${placeholders(projectIds.length)})`
    // Order by the cloth, then the piece: a person reads "cut 1, cut 2" of one
    // fabric together. Ordering by cut id alone is UUID order — stable but
    // meaningless, and it made a test depend on which id sorted first.
    const fabricRows = this.database
      .prepare(
        `SELECT a.project_id, a.cut_id, a.length_mm_used
           FROM project_cut a
           JOIN fabric_cut c ON c.id = a.cut_id
           JOIN fabric f ON f.id = c.fabric_id
          WHERE a.project_id IN (${placeholders(projectIds.length)})
          ORDER BY f.name COLLATE NOCASE ASC, c.position ASC`,
      )
      .all(...projectIds) as Row[]
    const threadRows = this.database.prepare(`SELECT * FROM project_thread ${clause}`).all(...projectIds) as Row[]
    const notionRows = this.database.prepare(`SELECT * FROM project_notion ${clause}`).all(...projectIds) as Row[]

    for (const row of fabricRows) {
      byProject.get(String(row.project_id))?.fabrics.push({
        cutId: String(row.cut_id),
        lengthMmUsed: nullableNumber(row.length_mm_used),
      })
    }
    for (const row of threadRows) {
      byProject.get(String(row.project_id))?.threads.push({
        threadId: String(row.thread_id),
        lengthMUsed: nullableNumber(row.length_m_used),
      })
    }
    for (const row of notionRows) {
      byProject.get(String(row.project_id))?.notions.push({
        notionId: String(row.notion_id),
        quantityUsed: nullableNumber(row.quantity_used),
      })
    }
    return byProject
  }

  list(filters: ProjectFilters = {}): Project[] {
    const where: string[] = []
    const parameters: Array<string | number> = []
    if (filters.status) {
      where.push('status = ?')
      parameters.push(filters.status)
    }
    if (filters.tag) {
      where.push(
        `id IN (SELECT l.entity_id FROM tag_link l JOIN tag t ON t.id = l.tag_id
                 WHERE l.entity_type = 'project' AND t.name = ? COLLATE NOCASE)`,
      )
      parameters.push(filters.tag)
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
    const rows = this.database
      .prepare(`SELECT ${PROJECT_COLUMNS} FROM project ${clause} ORDER BY updated_at DESC, title ASC`)
      .all(...parameters) as Row[]
    const ids = rows.map((row) => String(row.id))
    const allocations = this.#allocationsFor(ids)
    const photos = this.photos.listFor('project', ids)
    const tags = this.tags.namesFor('project', ids)
    return rows.map((row) =>
      toProject(row, allocations.get(String(row.id)) ?? emptyAllocations(), photos.get(String(row.id)) ?? [], tags.get(String(row.id)) ?? []),
    )
  }

  get(id: string): Project | null {
    const row = this.database.prepare(`SELECT ${PROJECT_COLUMNS} FROM project WHERE id = ?`).get(id) as Row | undefined
    if (!row) return null
    return toProject(
      row,
      this.#allocationsFor([id]).get(id) ?? emptyAllocations(),
      this.photos.listFor('project', [id]).get(id) ?? [],
      this.tags.namesFor('project', [id]).get(id) ?? [],
    )
  }

  #require(id: string): Project {
    const project = this.get(id)
    if (!project) throw new RecordNotFoundError(`No project with id ${id}.`)
    return project
  }

  create(input: ProjectInput, nowIso: string): Project {
    this.#assertViewExists(input.patternViewId)
    const id = randomUUID()
    this.database
      .prepare(
        `INSERT INTO project (id, title, pattern_view_id, status, consumed, started_on, finished_on,
          notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.title, input.patternViewId, input.status, input.startedOn, input.finishedOn, input.notes, nowIso, nowIso)
    this.tags.setFor('project', id, input.tags, nowIso)
    return this.#require(id)
  }

  replace(id: string, input: ProjectInput, nowIso: string): Project {
    const existing = this.#require(id)
    this.#assertViewExists(input.patternViewId)
    this.database
      .prepare(
        `UPDATE project SET title = ?, pattern_view_id = ?, status = ?, started_on = ?, finished_on = ?,
          notes = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.title, input.patternViewId, input.status, input.startedOn, input.finishedOn, input.notes, nowIso, id)

    // Reaching done consumes what was allocated, once.
    if (input.status === 'done' && existing.status !== 'done' && !existing.consumed) {
      this.#consume(id, nowIso)
    }
    // Moving off done un-consumes nothing: the cloth is already cut.
    this.tags.setFor('project', id, input.tags, nowIso)
    return this.#require(id)
  }

  delete(id: string, nowIso: string): void {
    this.#require(id)
    // No foreign key reaches the shared photo table, so the cascade is a step.
    this.photos.deleteAllFor('project', id)
    // A merge must not bring this back (v2-plan §10), so the deletion is remembered.
    rememberDeletion(this.database, 'project', id, nowIso)
    this.database.prepare('DELETE FROM project WHERE id = ?').run(id)
  }

  setAllocations(id: string, allocations: ProjectAllocations, nowIso: string): Project {
    const existing = this.#require(id)
    // The tables key on (project, target), so a repeated target is a 400 with a
    // sentence rather than a constraint error swallowed as a 500. A person taps
    // "Add" twice; the second tap should be told, not crash.
    this.#assertUnique(allocations.fabrics.map((allocation) => allocation.cutId), 'fabric cut')
    this.#assertUnique(allocations.threads.map((allocation) => allocation.threadId), 'thread')
    this.#assertUnique(allocations.notions.map((allocation) => allocation.notionId), 'notion')
    for (const allocation of allocations.fabrics) this.#assertCutExists(allocation.cutId)
    for (const allocation of allocations.threads) this.#assertExists('thread', allocation.threadId)
    for (const allocation of allocations.notions) this.#assertExists('notion', allocation.notionId)

    const consumeOnAllocating = existing.status === 'done' && !existing.consumed
    this.database.exec('BEGIN')
    try {
      this.database.prepare('DELETE FROM project_cut WHERE project_id = ?').run(id)
      this.database.prepare('DELETE FROM project_thread WHERE project_id = ?').run(id)
      this.database.prepare('DELETE FROM project_notion WHERE project_id = ?').run(id)
      const insertFabric = this.database.prepare(
        'INSERT INTO project_cut (project_id, cut_id, length_mm_used) VALUES (?, ?, ?)',
      )
      for (const allocation of allocations.fabrics) insertFabric.run(id, allocation.cutId, allocation.lengthMmUsed)
      const insertThread = this.database.prepare(
        'INSERT INTO project_thread (project_id, thread_id, length_m_used) VALUES (?, ?, ?)',
      )
      for (const allocation of allocations.threads) insertThread.run(id, allocation.threadId, allocation.lengthMUsed)
      const insertNotion = this.database.prepare(
        'INSERT INTO project_notion (project_id, notion_id, quantity_used) VALUES (?, ?, ?)',
      )
      for (const allocation of allocations.notions) insertNotion.run(id, allocation.notionId, allocation.quantityUsed)
      this.database.prepare('UPDATE project SET updated_at = ? WHERE id = ?').run(nowIso, id)
      if (consumeOnAllocating) this.#consume(id, nowIso)
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
    return this.#require(id)
  }

  #assertExists(kind: 'thread' | 'notion', targetId: string): void {
    const row = this.database.prepare(`SELECT 1 AS present FROM ${kind} WHERE id = ?`).get(targetId) as Row | undefined
    if (!row) throw new RecordValidationError(`No ${kind} with id ${targetId}.`)
  }

  #assertUnique(ids: readonly string[], label: string): void {
    if (new Set(ids).size !== ids.length) {
      throw new RecordValidationError(`A ${label} can be allocated only once. Change its amount instead of adding it twice.`)
    }
  }

  #assertCutExists(cutId: string): void {
    const row = this.database.prepare('SELECT 1 AS present FROM fabric_cut WHERE id = ?').get(cutId) as Row | undefined
    if (!row) throw new RecordValidationError(`No fabric cut with id ${cutId}.`)
  }

  #assertViewExists(patternViewId: string | null): void {
    if (patternViewId === null) return
    const row = this.database.prepare('SELECT 1 AS present FROM pattern_view WHERE id = ?').get(patternViewId) as Row | undefined
    if (!row) throw new RecordValidationError(`No pattern view with id ${patternViewId}.`)
  }

  #consume(projectId: string, nowIso: string): void {
    // The project took a named cut; only that cut is decremented.
    let consumedSomething = false
    const fabricRows = this.database
      .prepare('SELECT cut_id, length_mm_used FROM project_cut WHERE project_id = ?')
      .all(projectId) as Row[]
    const decrementCut = this.database.prepare(
      'UPDATE fabric_cut SET length_mm = MAX(0, length_mm - ?), updated_at = ? WHERE id = ? AND length_mm IS NOT NULL',
    )
    for (const row of fabricRows) {
      if (row.length_mm_used !== null && row.length_mm_used !== undefined && Number(row.length_mm_used) > 0) {
        const result = decrementCut.run(Number(row.length_mm_used), nowIso, String(row.cut_id))
        if (Number(result.changes) > 0) consumedSomething = true
      }
    }

    const threadRows = this.database
      .prepare('SELECT thread_id, length_m_used FROM project_thread WHERE project_id = ?')
      .all(projectId) as Row[]
    const decrementThread = this.database.prepare(
      'UPDATE thread SET length_m = MAX(0, length_m - ?) WHERE id = ? AND length_m IS NOT NULL',
    )
    for (const row of threadRows) {
      if (row.length_m_used !== null && row.length_m_used !== undefined && Number(row.length_m_used) > 0) {
        const result = decrementThread.run(Number(row.length_m_used), String(row.thread_id))
        if (Number(result.changes) > 0) consumedSomething = true
      }
    }

    const notionRows = this.database
      .prepare('SELECT notion_id, quantity_used FROM project_notion WHERE project_id = ?')
      .all(projectId) as Row[]
    const decrementNotion = this.database.prepare(
      'UPDATE notion SET quantity = MAX(0, quantity - ?) WHERE id = ? AND quantity IS NOT NULL',
    )
    for (const row of notionRows) {
      if (row.quantity_used !== null && row.quantity_used !== undefined && Number(row.quantity_used) > 0) {
        const result = decrementNotion.run(Number(row.quantity_used), String(row.notion_id))
        if (Number(result.changes) > 0) consumedSomething = true
      }
    }

    if (consumedSomething) {
      this.database.prepare('UPDATE project SET consumed = 1, updated_at = ? WHERE id = ?').run(nowIso, projectId)
    }
  }

  /** What other active projects have reserved, per `${kind}:${id}` — fabric reserved per cut. */
  #reserved(excludeProjectId: string): Record<string, number> {
    const reserved: Record<string, number> = {}
    const queries = [
      ['fabric', 'project_cut', 'cut_id', 'length_mm_used'],
      ['thread', 'project_thread', 'thread_id', 'length_m_used'],
      ['notion', 'project_notion', 'notion_id', 'quantity_used'],
    ] as const
    for (const [kind, table, idColumn, amountColumn] of queries) {
      const rows = this.database
        .prepare(
          `SELECT a.${idColumn} AS id, COALESCE(SUM(a.${amountColumn}), 0) AS n
             FROM ${table} a JOIN project p ON p.id = a.project_id
            WHERE p.status IN (${ACTIVE}) AND p.consumed = 0 AND p.id <> ?
            GROUP BY a.${idColumn}`,
        )
        .all(excludeProjectId) as Row[]
      for (const row of rows) reserved[keyOf(kind, String(row.id))] = Number(row.n)
    }
    return reserved
  }

  shortfall(projectId: string): ShortfallLine[] {
    const project = this.#require(projectId)
    const claims: AllocationClaim[] = [
      ...project.allocations.fabrics.map((a) => ({ kind: 'fabric' as const, targetId: a.cutId, amount: a.lengthMmUsed })),
      ...project.allocations.threads.map((a) => ({ kind: 'thread' as const, targetId: a.threadId, amount: a.lengthMUsed })),
      ...project.allocations.notions.map((a) => ({ kind: 'notion' as const, targetId: a.notionId, amount: a.quantityUsed })),
    ]
    if (claims.length === 0) return []

    const remaining: Record<string, number | null> = {}
    const widthMm: Record<string, number | null> = {}
    const fabricRole: Record<string, string | null> = {}
    const unwashed: Record<string, boolean> = {}

    // The claim is against a cut, so what is "left" is that cut's remaining —
    // the fabric's other cuts are other pieces of cloth.
    const cutIds = project.allocations.fabrics.map((a) => a.cutId)
    if (cutIds.length > 0) {
      const rows = this.database
        .prepare(
          `SELECT c.id AS id, c.length_mm AS length_mm, c.washed_on AS washed_on,
                  f.width_mm AS width_mm, f.role AS role
             FROM fabric_cut c JOIN fabric f ON f.id = c.fabric_id
            WHERE c.id IN (${placeholders(cutIds.length)})`,
        )
        .all(...cutIds) as Row[]
      for (const row of rows) {
        const key = keyOf('fabric', String(row.id))
        remaining[key] = nullableNumber(row.length_mm)
        widthMm[key] = nullableNumber(row.width_mm)
        fabricRole[key] = nullableText(row.role)
        // No wash recorded: the remaining length is a pre-wash figure.
        unwashed[key] = nullableText(row.washed_on) === null
      }
    }

    const threadIds = project.allocations.threads.map((a) => a.threadId)
    if (threadIds.length > 0) {
      const rows = this.database
        .prepare(`SELECT id, length_m FROM thread WHERE id IN (${placeholders(threadIds.length)})`)
        .all(...threadIds) as Row[]
      for (const row of rows) remaining[keyOf('thread', String(row.id))] = nullableNumber(row.length_m)
    }

    const notionIds = project.allocations.notions.map((a) => a.notionId)
    if (notionIds.length > 0) {
      const rows = this.database
        .prepare(`SELECT id, quantity FROM notion WHERE id IN (${placeholders(notionIds.length)})`)
        .all(...notionIds) as Row[]
      for (const row of rows) remaining[keyOf('notion', String(row.id))] = nullableNumber(row.quantity)
    }

    const widths = this.#requiredWidths(project.patternViewId)
    return computeShortfalls(claims, {
      remaining,
      reserved: this.#reserved(projectId),
      widthMm,
      fabricRole,
      requiredWidthMm: widths.fallback,
      requiredWidthByRole: widths.byRole,
      unwashed,
    })
  }

  /**
   * The view's fabric width requirements, by role. One vocabulary is shared
   * with `fabric.role` (v2 §22), so a lining is measured against the lining
   * requirement and the main cloth against the garment one. The first
   * requirement found — garment first — is the fallback for a role that does
   * not state a width, which keeps single-requirement views as they were.
   */
  #requiredWidths(viewId: string | null): { fallback: number | null; byRole: Record<string, number> } {
    if (!viewId) return { fallback: null, byRole: {} }
    const rows = this.database
      .prepare(
        `SELECT role, fabric_width_mm FROM pattern_requirement
          WHERE pattern_view_id = ? AND fabric_width_mm IS NOT NULL
          ORDER BY CASE role WHEN 'garment' THEN 0 ELSE 1 END, rowid ASC`,
      )
      .all(viewId) as Row[]
    const byRole: Record<string, number> = {}
    for (const row of rows) {
      const role = String(row.role)
      if (!(role in byRole)) byRole[role] = Number(row.fabric_width_mm)
    }
    const first = rows[0]
    return { fallback: first ? nullableNumber(first.fabric_width_mm) : null, byRole }
  }

  /**
   * The shortfall as a shopping list: short lines only, named, with the stored
   * source where there is one. Metric and canonical; the route presents it.
   */
  shoppingList(projectId: string): ShoppingListItem[] {
    const lines = this.shortfall(projectId).filter((line) => line.short > 0)
    if (lines.length === 0) return []

    const ids = {
      fabric: lines.filter((line) => line.kind === 'fabric').map((line) => line.targetId),
      thread: lines.filter((line) => line.kind === 'thread').map((line) => line.targetId),
      notion: lines.filter((line) => line.kind === 'notion').map((line) => line.targetId),
    }
    const describe = (kind: 'thread' | 'notion', columns: string): Map<string, Row> => {
      const byId = new Map<string, Row>()
      if (ids[kind].length === 0) return byId
      const rows = this.database
        .prepare(`SELECT id, ${columns} FROM ${kind} WHERE id IN (${placeholders(ids[kind].length)})`)
        .all(...ids[kind]) as Row[]
      for (const row of rows) byId.set(String(row.id), row)
      return byId
    }
    const threads = describe('thread', 'name, colour, source')
    const notions = describe('notion', 'name, spec, unit')

    return lines.map((line) => {
      if (line.kind === 'fabric') {
        // The claim names a cut; the line names the cloth, and — when the fabric
        // has more than one piece — which piece it is.
        const fabric = this.fabrics.fabricOfCut(line.targetId)
        const cutSuffix = fabric && fabric.cutCount > 1 ? `cut ${fabric.cutPosition + 1}` : null
        // The role reads in the line: "interfacing" is what you are buying, and
        // the cloth's own name alone does not say it (v2-plan §22, §1).
        const parts = fabric
          ? [fabric.role !== 'garment' ? fabric.role : null, nullableText(fabric.colour), cutSuffix].filter(
              (part): part is string => part !== null && part !== undefined,
            )
          : []
        return {
          kind: line.kind,
          targetId: line.targetId,
          name: fabric ? fabric.name : 'Unknown fabric',
          detail: parts.length > 0 ? parts.join(' · ') : null,
          source: fabric ? fabric.source : null,
          amount: line.short,
          unit: 'mm',
        }
      }
      if (line.kind === 'thread') {
        const row = threads.get(line.targetId)
        return {
          kind: line.kind,
          targetId: line.targetId,
          name: row ? String(row.name) : 'Unknown thread',
          detail: row ? nullableText(row.colour) : null,
          source: row ? nullableText(row.source) : null,
          amount: line.short,
          unit: 'm',
        }
      }
      const row = notions.get(line.targetId)
      return {
        kind: line.kind,
        targetId: line.targetId,
        name: row ? String(row.name) : 'Unknown notion',
        detail: row ? nullableText(row.spec) : null,
        source: null,
        amount: line.short,
        unit: row ? nullableText(row.unit) : null,
      }
    })
  }
}

export type { FabricAllocation, ThreadAllocation, NotionAllocation }

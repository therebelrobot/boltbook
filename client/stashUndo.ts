import type { StashKindConfig } from './fields'

export type StashKind = StashKindConfig['key']

export type UndoCall = <T = unknown>(
  path: string,
  options?: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown },
) => Promise<T>

/** Fired after an undo that happened away from the list, so the list can refresh. */
export const STASH_CHANGED_EVENT = 'boltbook:stash-changed'

export function notifyStashChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(STASH_CHANGED_EVENT))
}

const SERVER_OWNED_KEYS = new Set(['id', 'photos', 'cuts', 'swatches', 'createdAt', 'updatedAt'])

/** Dropping the server-owned fields, so an undo re-creates rather than conflicts. */
export function storableRecord(record: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (SERVER_OWNED_KEYS.has(key)) continue
    copy[key] = value
  }
  return copy
}

const nullableValue = (value: unknown): unknown => (value === undefined ? null : value)

function cutPayload(cut: Record<string, unknown>): Record<string, unknown> {
  return {
    lengthMm: nullableValue(cut.lengthMm),
    originalLengthMm: nullableValue(cut.originalLengthMm),
    lengthPreWashMm: nullableValue(cut.lengthPreWashMm),
    lengthPostWashMm: nullableValue(cut.lengthPostWashMm),
    washedOn: nullableValue(cut.washedOn),
    costMinor: nullableValue(cut.costMinor),
    currency: nullableValue(cut.currency),
    acquiredOn: nullableValue(cut.acquiredOn),
  }
}

function swatchPayload(swatch: Record<string, unknown>): Record<string, unknown> {
  return {
    hex: swatch.hex,
    name: nullableValue(swatch.name),
    // The source photo's bytes are not kept after a delete, so the restored
    // swatch keeps its colour and name without a dangling source id.
    sourcePhotoId: null,
  }
}

/**
 * Undo a stash delete: recreate the record, then put back what the create
 * endpoint does not accept — a fabric's cuts (including the wash measurements)
 * and its colour swatches.
 *
 * A new fabric is born with one empty cut. That cut is filled with the
 * snapshot's first piece rather than left beside an added copy, so a one-cut
 * fabric comes back as one cut, in its original order.
 */
export async function undoStashDelete(
  kind: StashKind,
  path: string,
  snapshot: Record<string, unknown>,
  call: UndoCall,
): Promise<void> {
  const created = await call<{ id: string }>(path, { method: 'POST', body: storableRecord(snapshot) })
  if (kind !== 'fabric') return

  const cuts = Array.isArray(snapshot.cuts) ? (snapshot.cuts as Array<Record<string, unknown>>) : []
  const fabric = await call<{ cuts?: Array<{ id: string }> }>(`${path}/${created.id}`)
  const initialCutId = fabric.cuts?.[0]?.id ?? null
  for (const [index, cut] of cuts.entries()) {
    const body = cutPayload(cut)
    if (index === 0 && initialCutId !== null) {
      await call(`${path}/${created.id}/cuts/${initialCutId}`, { method: 'PUT', body })
    } else {
      await call(`${path}/${created.id}/cuts`, { method: 'POST', body })
    }
  }

  const swatches = Array.isArray(snapshot.swatches) ? (snapshot.swatches as Array<Record<string, unknown>>) : []
  for (const swatch of swatches) {
    await call(`${path}/${created.id}/swatches`, { method: 'POST', body: swatchPayload(swatch) })
  }
}

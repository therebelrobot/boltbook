import type { ConsumableKind } from '../shared/model'
import { toStored, type LengthUnit } from './units'

/**
 * Project allocation and shopping-list units.
 *
 * The API stores canonical metric amounts — millimetres for fabric, metres for
 * thread — while the interface shows and accepts the device's unit. Notions
 * are counts, so they never convert.
 */

/** A typed allocation amount, in the device's unit, as the canonical value the API stores. */
export function allocationAmountFromInput(
  raw: string,
  kind: ConsumableKind,
  unit: LengthUnit,
): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  if (kind === 'fabric') return toStored(parsed, 'fabricLength', unit)
  if (kind === 'thread') return toStored(parsed, 'threadLength', unit)
  return parsed
}

/** What an allocation amount input is asking for, in the device's unit. */
export function allocationAmountPlaceholder(kind: ConsumableKind, unit: LengthUnit): string {
  if (kind === 'fabric') return unit === 'metric' ? 'mm used' : 'yd used'
  if (kind === 'thread') return unit === 'metric' ? 'metres used' : 'yards used'
  return 'quantity used'
}

/** The shopping-list endpoint in the active unit, optionally as its text form. */
export function shoppingListPath(projectId: string, unit: LengthUnit, format?: 'text'): string {
  const query = new URLSearchParams({ units: unit })
  if (format) query.set('format', format)
  return `/api/projects/${projectId}/shopping-list?${query.toString()}`
}

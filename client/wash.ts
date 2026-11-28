import { formatStored } from './units'
import type { LengthUnit } from './units'

/**
 * Shrinkage, as the cloth measures it (v2-plan §17).
 *
 * Linen and cotton shrink, and one number cannot be right both before and after
 * the wash. These two functions are the honest display of the pair: a signed
 * percentage, and the "3.00 m → 2.85 m, −5%" line the detail screen shows.
 *
 * Both are pure, so the arithmetic is tested without a browser — and neither
 * invents a figure: with one measurement missing there is nothing to compare.
 */

/** Signed percentage change, e.g. -5 for a 5% shrink. Null when either side is missing or zero. */
export function shrinkagePercent(preWashMm: number | null, postWashMm: number | null): number | null {
  if (preWashMm === null || postWashMm === null) return null
  if (preWashMm <= 0) return null
  return Math.round(((postWashMm - preWashMm) / preWashMm) * 1000) / 10
}

/** The line a person reads, in their own unit: "3.00 yd → 2.85 yd, −5%". */
export function shrinkSummary(
  preWashMm: number | null,
  postWashMm: number | null,
  unit: LengthUnit,
): string | null {
  const percent = shrinkagePercent(preWashMm, postWashMm)
  if (percent === null) return null
  const before = formatStored(preWashMm, 'fabricLength', unit)
  const after = formatStored(postWashMm, 'fabricLength', unit)
  // A typographic minus for reading; a positive change would be a measurement
  // error the server refuses, so it never reaches here in practice.
  const sign = percent < 0 ? '−' : '+'
  return `${before} → ${after}, ${sign}${Math.abs(percent)}%`
}

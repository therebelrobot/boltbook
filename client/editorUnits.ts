import { fromStored, type LengthUnit } from './units'

/**
 * The inline editors on a detail screen — a fabric's cuts and a pattern's
 * requirements — keep their fields as strings in `useState` and re-render in
 * place when the unit preference changes. Without re-deriving those strings,
 * a row opened in metric keeps its metric numbers under a newly imperial
 * label (and the reverse), and saving then converts the old number in the new
 * unit: 2500 mm becomes 3 mm, or 900 mm becomes 900 yd.
 *
 * Both helpers are pure and here: the row keys include the unit so React
 * remounts the row with fresh values, and the value builders are what the
 * remount reads.
 */

const shown = (stored: number | null, kind: 'fabricLength' | 'fabricWidth', unit: LengthUnit): string =>
  stored === null ? '' : String(fromStored(stored, kind, unit))

export interface CutLengthFields {
  remaining: string
  bought: string
  preWash: string
  postWash: string
}

/** The length inputs of one cut, in the device's unit, derived from the stored piece. */
export function cutLengthFields(
  cut: {
    lengthMm: number | null
    originalLengthMm: number | null
    lengthPreWashMm: number | null
    lengthPostWashMm: number | null
  },
  unit: LengthUnit,
): CutLengthFields {
  return {
    remaining: shown(cut.lengthMm, 'fabricLength', unit),
    bought: shown(cut.originalLengthMm, 'fabricLength', unit),
    preWash: shown(cut.lengthPreWashMm ?? cut.originalLengthMm, 'fabricLength', unit),
    postWash: shown(cut.lengthPostWashMm, 'fabricLength', unit),
  }
}

export interface RequirementLengthFields {
  length: string
  width: string
}

/** The amount and width inputs of one requirement, in the device's unit. */
export function requirementLengthFields(
  requirement: { lengthMm: number | null; fabricWidthMm: number | null },
  unit: LengthUnit,
): RequirementLengthFields {
  return {
    length: shown(requirement.lengthMm, 'fabricLength', unit),
    width: shown(requirement.fabricWidthMm, 'fabricWidth', unit),
  }
}

/** A row key that changes with the unit, so its inputs remount in the new unit. */
export function unitRowKey(id: string, unit: LengthUnit): string {
  return `${id}:${unit}`
}

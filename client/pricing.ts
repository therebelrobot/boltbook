/**
 * Price per length, derived from the cuts.
 *
 * Money has one home — the cut — so a fabric's rate is the **length-weighted
 * average of the pieces that have both a price and a measured length**. Nothing
 * here is stored, and nothing is guessed: a cut with a price and no length
 * contributes to what the cloth cost, but not to the rate.
 *
 * A rate across currencies would be meaningless (docs/adr/0001's plaintext
 * stance says nothing about exchange rates, and nothing here fetches one), so
 * the summary is per currency, as every money total in boltbook is.
 */

export interface PricedCut {
  costMinor: number | null
  currency: string | null
  lengthMm: number | null
}

export interface CurrencyPrice {
  currency: string
  /** What the priced pieces in this currency cost, in all. */
  costMinor: number
  /** Priced cuts in this currency, whether or not their length is known. */
  cutsPriced: number
  /** Priced cuts whose length is known — the ones the rate is computed over. */
  cutsCounted: number
  /** The length the rate was computed over, in millimetres. */
  lengthMm: number
  /**
   * Minor units per metre, length-weighted over the pieces that were both
   * priced and measured. Null when no priced cut has a measured length: the
   * total is still shown, the rate is not invented. When `cutsCounted` is less
   * than `cutsPriced` the rate covers only some pieces, and the screen says so.
   */
  rateMinorPerMetre: number | null
}

/**
 * The stored rate is per metre; a yard is 0.9144 of one. Kept pure and apart
 * from the money formatting, so the conversion is testable without a locale.
 */
export function rateMinorPerUnit(minorPerMetre: number, unit: 'metric' | 'imperial'): number {
  return unit === 'imperial' ? minorPerMetre * 0.9144 : minorPerMetre
}

/**
 * The unit a rate is quoted in. Deliberately not `unitLabel('fabricLength')`,
 * which is millimetres — a price per millimetre is a different number by a
 * factor of a thousand, so the rate names its own unit.
 */
export function rateUnitLabel(unit: 'metric' | 'imperial'): string {
  return unit === 'imperial' ? 'yd' : 'm'
}

/** A single cut's rate, or null when it has no price or no length to divide by. */
export function cutRateMinorPerMetre(cut: PricedCut): number | null {
  if (cut.costMinor === null || cut.lengthMm === null) return null
  if (cut.lengthMm <= 0) return null
  return (cut.costMinor * 1000) / cut.lengthMm
}

/**
 * The per-currency summary of a fabric's cuts: what it cost, and what that works
 * out at per metre. Cuts without a price are ignored entirely — a gift has no
 * rate — and a cost with no currency cannot join a total, because a number
 * without a unit is not money.
 */
export function priceSummary(cuts: readonly PricedCut[]): CurrencyPrice[] {
  const byCurrency = new Map<
    string,
    {
      costMinor: number
      /** Only the cost of the pieces with a measured length — the numerator. */
      ratedCostMinor: number
      cutsPriced: number
      cutsCounted: number
      lengthMm: number
    }
  >()

  for (const cut of cuts) {
    if (cut.costMinor === null || !cut.currency) continue
    const currency = cut.currency
    const entry = byCurrency.get(currency) ?? { costMinor: 0, ratedCostMinor: 0, cutsPriced: 0, cutsCounted: 0, lengthMm: 0 }
    entry.costMinor += cut.costMinor
    entry.cutsPriced += 1
    if (cut.lengthMm !== null && cut.lengthMm > 0) {
      // A piece with no measured length is in the total but not in the rate:
      // dividing its cost by another piece's length would inflate the rate.
      entry.ratedCostMinor += cut.costMinor
      entry.cutsCounted += 1
      entry.lengthMm += cut.lengthMm
    }
    byCurrency.set(currency, entry)
  }

  return [...byCurrency.entries()]
    .map(([currency, entry]) => ({
      currency,
      costMinor: entry.costMinor,
      cutsPriced: entry.cutsPriced,
      cutsCounted: entry.cutsCounted,
      lengthMm: entry.lengthMm,
      // Length-weighted by construction: rated cost over the length it covers.
      rateMinorPerMetre: entry.lengthMm > 0 ? (entry.ratedCostMinor * 1000) / entry.lengthMm : null,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency))
}

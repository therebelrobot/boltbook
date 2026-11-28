import test from 'node:test'
import assert from 'node:assert/strict'
import { cutRateMinorPerMetre, priceSummary, rateMinorPerUnit, type PricedCut } from '../client/pricing'

/**
 * Price per cut: money lives on the cut, and a fabric's rate is the
 * length-weighted average of the pieces that have both a price and a length
 * (v2-plan §16). These are the pure sums behind the detail screen.
 */

const cut = (costMinor: number | null, lengthMm: number | null, currency: string | null = 'USD'): PricedCut => ({
  costMinor,
  currency,
  lengthMm,
})

test('two cuts at different prices produce a length-weighted rate', () => {
  // 3 m at $45.00 and 2 m at $28.00 → $73.00 over 5 m, not the mean of the
  // two per-metre rates (which would weight each piece equally).
  const [summary] = priceSummary([cut(4500, 3000), cut(2800, 2000)])
  assert.equal(summary!.currency, 'USD')
  assert.equal(summary!.costMinor, 7300)
  assert.equal(summary!.lengthMm, 5000)
  assert.equal(summary!.rateMinorPerMetre, 1460) // $14.60/m
  assert.equal(summary!.cutsPriced, 2)
  assert.equal(summary!.cutsCounted, 2)
})

test('a cut with a price and no length is in the total but not the rate', () => {
  const [summary] = priceSummary([cut(4500, 3000), cut(1200, null)])
  assert.equal(summary!.costMinor, 5700)
  assert.equal(summary!.rateMinorPerMetre, 1500) // still over the one measured piece
  assert.equal(summary!.cutsPriced, 2)
  assert.equal(summary!.cutsCounted, 1) // the UI says "over 1 of 2 pieces"
})

test('a priced cut with no measured piece yields the total and no rate', () => {
  const [summary] = priceSummary([cut(4500, null)])
  assert.equal(summary!.costMinor, 4500)
  assert.equal(summary!.rateMinorPerMetre, null)
})

test('currencies never combine into one rate', () => {
  const summary = priceSummary([cut(4500, 3000, 'USD'), cut(500, 2000, 'EUR')])
  assert.deepEqual(
    summary.map((entry) => [entry.currency, entry.costMinor, entry.rateMinorPerMetre]),
    [
      ['EUR', 500, 250],
      ['USD', 4500, 1500],
    ],
  )
})

test('a cut with no price contributes nothing — not even its length', () => {
  const summary = priceSummary([cut(4500, 3000), cut(null, 2000)])
  assert.equal(summary.length, 1)
  assert.equal(summary[0]!.costMinor, 4500)
  assert.equal(summary[0]!.lengthMm, 3000)
  assert.equal(summary[0]!.cutsCounted, 1)
  assert.equal(summary[0]!.cutsPriced, 1)
})

test('a cost with no currency cannot join a total', () => {
  assert.deepEqual(priceSummary([cut(4500, 3000, null)]), [])
})

test('a zero-length cut is not divided by', () => {
  assert.equal(cutRateMinorPerMetre(cut(4500, 0)), null)
  const [summary] = priceSummary([cut(4500, 0)])
  assert.equal(summary!.costMinor, 4500)
  assert.equal(summary!.rateMinorPerMetre, null)
})

test('the displayed rate follows the unit preference, one number', () => {
  // $18.00/m shown as yards is 0.9144 of the per-metre figure.
  assert.equal(rateMinorPerUnit(1800, 'metric'), 1800)
  assert.equal(Math.round(rateMinorPerUnit(1800, 'imperial')), 1646) // $16.46/yd
})

test('one cut rates on its own, and none of these invent a number', () => {
  assert.equal(cutRateMinorPerMetre(cut(4500, 2500)), 1800) // $18.00/m
  assert.equal(cutRateMinorPerMetre(cut(4500, null)), null)
  assert.equal(cutRateMinorPerMetre(cut(null, 2500)), null)
  assert.deepEqual(priceSummary([]), [])
})

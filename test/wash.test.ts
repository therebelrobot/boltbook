import test from 'node:test'
import assert from 'node:assert/strict'
import { shrinkagePercent, shrinkSummary } from '../client/wash'

/**
 * Shrinkage (v2-plan §17): the pair of measurements around a first wash. The
 * percentage is signed and unit-tested; the line is what the detail screen
 * shows. Neither invents a figure when a measurement is missing.
 */

test('3.00 m to 2.85 m is a 5% shrink', () => {
  assert.equal(shrinkagePercent(3000, 2850), -5)
})

test('the line reads in the device unit, with the sign', () => {
  // Metric renders metres above a metre — the issue's own example.
  assert.equal(shrinkSummary(3000, 2850, 'metric'), '3.00 m → 2.85 m, −5%')
  // Imperial reads in yards.
  assert.equal(shrinkSummary(3000, 2850, 'imperial'), '3.28 yd → 3.12 yd, −5%')
})

test('a tenth of a percent is kept, not rounded away', () => {
  // 2000 mm → 1998 mm is a 0.1% shrink; rounding to whole percent would say 0%.
  assert.equal(shrinkagePercent(2000, 1998), -0.1)
})

test('with one measurement missing there is nothing to compare', () => {
  assert.equal(shrinkagePercent(null, 2850), null)
  assert.equal(shrinkagePercent(3000, null), null)
  assert.equal(shrinkSummary(3000, null, 'metric'), null)
})

test('a zero pre-wash length is not divided by', () => {
  assert.equal(shrinkagePercent(0, 0), null)
})

test('a measured piece that grew is reported as a positive change', () => {
  // The server refuses post > pre, so this can only come from odd data — the
  // display must not pretend it is a shrink.
  assert.equal(shrinkagePercent(2000, 2100), 5)
})

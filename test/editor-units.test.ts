import test from 'node:test'
import assert from 'node:assert/strict'
import { cutLengthFields, requirementLengthFields, unitRowKey } from '../client/editorUnits'
import { toStoredKeeping } from '../client/units'

/**
 * The inline editors on a detail screen (a fabric's cuts, a pattern's
 * requirements) show stored measures in the device's unit. When the unit
 * preference changes while the screen stays open, the rows must re-derive
 * their values from the stored record: a value left from the old unit would
 * be labelled with the new unit and converted on save.
 */

test('cut fields derive from the stored piece in either unit', () => {
  const cut = { lengthMm: 2500, originalLengthMm: 2500, lengthPreWashMm: null, lengthPostWashMm: null }
  assert.deepEqual(cutLengthFields(cut, 'metric'), {
    remaining: '2500',
    bought: '2500',
    preWash: '2500',
    postWash: '',
  })
  assert.deepEqual(cutLengthFields(cut, 'imperial'), {
    remaining: '2.73',
    bought: '2.73',
    preWash: '2.73',
    postWash: '',
  })
})

test('a recorded wash measurement and an unknown length stay honest', () => {
  const cut = { lengthMm: 900, originalLengthMm: 1000, lengthPreWashMm: 1000, lengthPostWashMm: 950 }
  assert.deepEqual(cutLengthFields(cut, 'imperial'), {
    remaining: '0.98',
    bought: '1.09',
    preWash: '1.09',
    postWash: '1.04',
  })
  assert.deepEqual(
    cutLengthFields({ lengthMm: null, originalLengthMm: null, lengthPreWashMm: null, lengthPostWashMm: null }, 'imperial'),
    { remaining: '', bought: '', preWash: '', postWash: '' },
  )
})

test('a row key changes with the unit so the inputs remount in the new unit', () => {
  assert.notEqual(unitRowKey('cut-1', 'metric'), unitRowKey('cut-1', 'imperial'))
  assert.equal(unitRowKey('cut-1', 'metric'), unitRowKey('cut-1', 'metric'))
  assert.notEqual(unitRowKey('cut-1', 'metric'), unitRowKey('cut-2', 'metric'))
})

test('a metric value left under an imperial label would be read as yards on save', () => {
  // Without re-deriving, a 2500 mm cut shows "2500" under "mm"; switching to
  // yards leaves that string and saving reads 2500 yd (2,286,000 mm). The
  // reverse reads 2.73 mm. cutLengthFields gives the new unit's value instead.
  const cut = { lengthMm: 2500, originalLengthMm: 2500, lengthPreWashMm: null, lengthPostWashMm: null }
  const stale = cutLengthFields(cut, 'metric').remaining
  assert.equal(toStoredKeeping(cut.lengthMm, Number(stale), 'fabricLength', 'imperial'), 2_286_000)
  assert.equal(toStoredKeeping(cut.lengthMm, Number(cutLengthFields(cut, 'imperial').remaining), 'fabricLength', 'imperial'), 2500)
  assert.equal(toStoredKeeping(cut.lengthMm, Number('2.73'), 'fabricLength', 'metric'), 3)
  assert.equal(toStoredKeeping(cut.lengthMm, Number(cutLengthFields(cut, 'metric').remaining), 'fabricLength', 'metric'), 2500)
})

test('requirement fields derive from the stored requirement in either unit', () => {
  const requirement = { lengthMm: 995, fabricWidthMm: 1400 }
  assert.deepEqual(requirementLengthFields(requirement, 'metric'), { length: '995', width: '1400' })
  assert.deepEqual(requirementLengthFields(requirement, 'imperial'), { length: '1.09', width: '55.12' })
  assert.deepEqual(requirementLengthFields({ lengthMm: null, fabricWidthMm: null }, 'imperial'), { length: '', width: '' })
})

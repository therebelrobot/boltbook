import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_WHITE_BALANCE,
  inputFromGains,
  NEUTRAL_GAINS,
  applyGains,
  gainsFrom,
  greyWorldGains,
  isNeutral,
  neutralGains,
} from '../client/whiteBalance'

/**
 * White balance (v2-plan §21). Gains, not re-encoded bytes: the same numbers
 * preview the photo, render it everywhere it appears, and feed the swatch
 * reader. These assertions are about the claims the sliders make.
 */

test('no correction is the identity, and the renderer can tell', () => {
  assert.equal(isNeutral(NEUTRAL_GAINS), true)
  const identity = gainsFrom(DEFAULT_WHITE_BALANCE)
  assert.ok(isNeutral(identity), JSON.stringify(identity))
  assert.deepEqual(applyGains([120, 120, 120], NEUTRAL_GAINS), [120, 120, 120])
})

test('warming lifts red and lowers blue; cooling does the reverse', () => {
  const warm = gainsFrom({ ...DEFAULT_WHITE_BALANCE, temperature: 0.8 })
  assert.ok(warm.red > 1 && warm.blue < 1)
  assert.ok(Math.abs(warm.green - 1) < 0.001, 'warming alone leaves green alone')

  const cool = gainsFrom({ ...DEFAULT_WHITE_BALANCE, temperature: -0.8 })
  assert.ok(cool.red < 1 && cool.blue > 1)
})

test('tint pushes green against magenta', () => {
  const green = gainsFrom({ ...DEFAULT_WHITE_BALANCE, tint: 0.8 })
  assert.ok(green.green > 1)
  const magenta = gainsFrom({ ...DEFAULT_WHITE_BALANCE, tint: -0.8 })
  assert.ok(magenta.green < 1)
})

test('exposure scales every channel — brightness without a hue shift', () => {
  const bright = gainsFrom({ ...DEFAULT_WHITE_BALANCE, exposure: 1.5 })
  assert.ok(bright.red > 1 && bright.green > 1 && bright.blue > 1)
  // Equal scaling keeps the ratios, so the hue does not move.
  assert.ok(Math.abs(bright.red / bright.green - 1) < 0.001)
  assert.ok(Math.abs(bright.green / bright.blue - 1) < 0.001)
})

test('sliders are clamped, so a wild value cannot wreck the preview', () => {
  const wild = gainsFrom({ temperature: 9, tint: -9, exposure: 99 })
  assert.ok(wild.red <= 4 && wild.green >= 0.25 && wild.blue <= 4)
})

test('a tapped neutral patch becomes neutral', () => {
  // A warm-cast grey: red high, blue low. The gains must bring the channels
  // together, which is what "make this grey" means.
  const gains = neutralGains([150, 120, 100])
  assert.ok(gains.red < 1 && gains.blue > 1)
  const corrected = applyGains([150, 120, 100], gains)
  assert.ok(Math.max(...corrected) - Math.min(...corrected) <= 1, JSON.stringify(corrected))
})

test('a black or blown sample says nothing about white, and is left alone', () => {
  assert.deepEqual(neutralGains([0, 0, 0]), NEUTRAL_GAINS)
  assert.deepEqual(neutralGains([2, 3, 4]), NEUTRAL_GAINS)
  assert.deepEqual(neutralGains([0, 120, 120]), NEUTRAL_GAINS)
})

test('grey world finds the cast in an average, and does nothing to a neutral frame', () => {
  const warm = greyWorldGains([
    [150, 120, 100],
    [160, 128, 108],
  ])
  assert.ok(warm.red < 1 && warm.blue > 1)

  const neutral = greyWorldGains([
    [120, 120, 120],
    [130, 130, 130],
  ])
  assert.ok(isNeutral(neutral), JSON.stringify(neutral))
  assert.equal(greyWorldGains([]), NEUTRAL_GAINS)
})

test('a tapped neutral lands on sliders that reproduce it', () => {
  // Pick a cast, convert to gains, back to sliders, forward to gains again: the
  // person sees the correction on the sliders and can nudge it from there.
  for (const gains of [neutralGains([150, 120, 100]), neutralGains([90, 110, 140]), neutralGains([200, 180, 150])]) {
    const roundTripped = gainsFrom(inputFromGains(gains))
    assert.ok(Math.abs(roundTripped.red - gains.red) < 0.05, `red ${roundTripped.red} vs ${gains.red}`)
    assert.ok(Math.abs(roundTripped.green - gains.green) < 0.05, `green ${roundTripped.green} vs ${gains.green}`)
    assert.ok(Math.abs(roundTripped.blue - gains.blue) < 0.05, `blue ${roundTripped.blue} vs ${gains.blue}`)
  }
})

test('a cast whose correction exposure is not 1 still lands on sliders that neutralise it', () => {
  // The temperature inverse must not scale with the average gain: a brighter
  // correction (exposure > 1) otherwise asks for a temperature that is too
  // large, and the preview keeps a cast on the patch the person tapped.
  for (const patch of [
    [110, 215, 210],
    [150, 110, 80],
    [80, 110, 150],
    [210, 180, 150],
  ] as Array<[number, number, number]>) {
    const gains = neutralGains(patch)
    const roundTripped = gainsFrom(inputFromGains(gains))
    assert.ok(Math.abs(roundTripped.red - gains.red) < 0.02, `red ${roundTripped.red} vs ${gains.red}`)
    assert.ok(Math.abs(roundTripped.green - gains.green) < 0.02, `green ${roundTripped.green} vs ${gains.green}`)
    assert.ok(Math.abs(roundTripped.blue - gains.blue) < 0.02, `blue ${roundTripped.blue} vs ${gains.blue}`)

    const corrected = applyGains(patch, roundTripped)
    assert.ok(
      Math.max(...corrected) - Math.min(...corrected) <= 1,
      `${patch.join(',')} corrected to ${corrected.join(',')}`,
    )
  }
})

test('applying gains clamps rather than wrapping', () => {
  assert.deepEqual(applyGains([250, 250, 250], { red: 2, green: 2, blue: 2 }), [255, 255, 255])
  assert.deepEqual(applyGains([5, 5, 5], { red: 0.25, green: 0.25, blue: 0.25 }), [1, 1, 1])
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COLOUR_NAMES,
  deltaE,
  hexDistance,
  hexToOklab,
  hexToRgb,
  nearestColourName,
  normaliseHex,
  rgbToOklab,
} from '../shared/colour'
import { quantise, samplePixels } from '../client/quantise'

/**
 * Colour maths (v2-plan §18). The filter and the reader share these, so the
 * assertions are about *perceptual* claims a person would make: near colours
 * are near, far ones are far, and the quantiser finds the colours that are
 * actually in the pixels.
 */

test('a hex value is six digits, any case, and nothing else', () => {
  assert.equal(normaliseHex('#AABBCC'), '#aabbcc')
  assert.equal(normaliseHex('  #aabbcc  '), '#aabbcc')
  assert.equal(normaliseHex('#abc'), null)
  assert.equal(normaliseHex('aabbcc'), null)
  assert.equal(normaliseHex('#aabbcg'), null)
})

test('hex to rgb', () => {
  assert.deepEqual(hexToRgb('#ff0080'), { r: 255, g: 0, b: 128 })
  assert.equal(hexToRgb('nope'), null)
})

test('OKLab: black is dark, white is light, and both are neutral', () => {
  const black = rgbToOklab({ r: 0, g: 0, b: 0 })
  const white = rgbToOklab({ r: 255, g: 255, b: 255 })
  assert.equal(black.l, 0)
  assert.ok(Math.abs(white.l - 1) < 0.001)
  assert.ok(Math.abs(black.a) < 0.001 && Math.abs(black.b) < 0.001)
  assert.ok(Math.abs(white.a) < 0.001 && Math.abs(white.b) < 0.001)
})

test('two greens a person calls the same are closer than green and red', () => {
  const near = hexDistance('#4e7a4a', '#527d4c')!
  const far = hexDistance('#4e7a4a', '#b23a34')!
  assert.ok(near < 0.02, `near pair was ${near}`)
  assert.ok(far > 0.15, `far pair was ${far}`)
})

test('distance is symmetric and zero for itself', () => {
  const a = hexToOklab('#3a5e9a')!
  const b = hexToOklab('#b08c5a')!
  assert.equal(deltaE(a, b), deltaE(b, a))
  assert.equal(deltaE(a, a), 0)
  assert.equal(hexDistance('not-a-colour', '#ffffff'), null)
})

test('a colour is named from the nearest word, and the vocabulary is usable', () => {
  assert.equal(nearestColourName('#4f7b4b'), 'green')
  assert.equal(nearestColourName('#232b46'), 'navy')
  assert.equal(nearestColourName('#f6f6f6'), 'white')
  assert.equal(nearestColourName('garbage'), null)
  // Every entry must parse, or it can never be chosen.
  for (const entry of COLOUR_NAMES) assert.ok(hexToOklab(entry.hex), `${entry.name} is not a colour`)
})

test('the quantiser finds the colours that are in the pixels', () => {
  // Three flat patches: green, navy, cream — a third each.
  const pixels = [
    ...Array.from({ length: 100 }, () => [78, 122, 74]),
    ...Array.from({ length: 100 }, () => [35, 43, 69]),
    ...Array.from({ length: 100 }, () => [242, 236, 217]),
  ] as Array<[number, number, number]>

  const colours = quantise(pixels, 3)
  assert.equal(colours.length, 3)
  // Ordered by how much of the photo they cover, and covering it all.
  const total = colours.reduce((sum, colour) => sum + colour.share, 0)
  assert.ok(Math.abs(total - 1) < 0.001)
  const nearest = colours.map((colour) => nearestColourName(colour.hex))
  assert.ok(nearest.includes('green') || nearest.includes('olive'), 'a green patch is found as green')
  assert.ok(nearest.includes('navy') || nearest.includes('charcoal'), 'a navy patch is found as navy')
  assert.ok(nearest.includes('ivory') || nearest.includes('beige'), 'a cream patch is found as cream')
})

test('the quantiser never invents a colour it did not see', () => {
  const pixels = Array.from({ length: 400 }, () => [120, 120, 120]) as Array<[number, number, number]>
  const colours = quantise(pixels, 5)
  // One colour in, one colour out — however many were asked for.
  assert.equal(colours.length, 1)
  assert.equal(colours[0]!.share, 1)
  assert.equal(nearestColourName(colours[0]!.hex), 'grey')
})

test('sampling noise in a flat patch folds into one key', () => {
  // A grey patch with a few values of jitter: one colour to a person, and one
  // key on the strip — not the five a k-means would otherwise return.
  const pixels = Array.from({ length: 500 }, (_, index) => [120 + (index % 7), 121 + (index % 5), 119 + (index % 3)]) as Array<
    [number, number, number]
  >
  const colours = quantise(pixels, 5)
  assert.equal(colours.length, 1)
  assert.equal(colours[0]!.share, 1)
})

test('the quantiser is deterministic', () => {
  const pixels = Array.from({ length: 300 }, (_, index) => [(index * 7) % 256, (index * 13) % 256, (index * 29) % 256]) as Array<
    [number, number, number]
  >
  assert.deepEqual(quantise(pixels, 4), quantise(pixels, 4))
})

test('sampling keeps every nth pixel, and refuses an empty array', () => {
  const pixels = Array.from({ length: 100 }, (_, index) => [index, 0, 0]) as Array<[number, number, number]>
  const sampled = samplePixels(pixels, 10)
  assert.equal(sampled.length, 10)
  assert.deepEqual(quantise([], 3), [])
})

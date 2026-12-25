import test from 'node:test'
import assert from 'node:assert/strict'
import {
  centredAspect,
  clampCrop,
  cropFromFractions,
  cropScale,
  fitAspect,
  fullCrop,
  normalizeDegrees,
  normalizeTurns,
  pointInImage,
  pointInRotatedFrame,
  pointInRotatedFrameAt,
  rotatedFrameSize,
  rotatedPlacement,
  rotatedSize,
  sourcePlacement,
} from '../client/crop'
import { resolvePhotoCrop } from '../client/photo'

/**
 * Crop and quarter-turn geometry (v2-plan §13). The canvas maths is impossible
 * to eyeball, so the corners are asserted where a rotation goes wrong: a quarter
 * turn must put the source's top-left at the frame's top-right, and each case
 * must map the four corners onto the four corners.
 */

/** Rounding a half turn lands on -0; `|| 0` keeps deep-equal honest. */
const round = (value: number): number => Math.round(value) || 0

const CORNERS = (width: number, height: number) => [
  { x: 0, y: 0 },
  { x: width, y: 0 },
  { x: width, y: height },
  { x: 0, y: height },
]

test('a quarter turn swaps the frame axes; two turns do not', () => {
  assert.deepEqual(rotatedSize(100, 50, 0), { width: 100, height: 50 })
  assert.deepEqual(rotatedSize(100, 50, 1), { width: 50, height: 100 })
  assert.deepEqual(rotatedSize(100, 50, 2), { width: 100, height: 50 })
  assert.deepEqual(rotatedSize(100, 50, 3), { width: 50, height: 100 })
})

test('turns normalise, including past a full cycle', () => {
  assert.equal(normalizeTurns(4), 0)
  assert.equal(normalizeTurns(5), 1)
  assert.equal(normalizeTurns(-1), 3)
})

test('a quarter turn clockwise sends the top-left corner to the top-right', () => {
  const placed = pointInRotatedFrame(1, 100, 50, 0, 0)
  // The frame is 50 × 100 after the turn; the source's origin lands top-right.
  assert.deepEqual([Math.round(placed.x), Math.round(placed.y)], [50, 0])
})

test('every quarter turn maps the four corners onto the four corners', () => {
  for (const turns of [0, 1, 2, 3] as const) {
    const frame = rotatedSize(100, 50, turns)
    const mapped = CORNERS(100, 50).map((corner) => pointInRotatedFrame(turns, 100, 50, corner.x, corner.y))
    const xs = mapped.map((point) => round(point.x)).sort((a, b) => a - b)
    const ys = mapped.map((point) => round(point.y)).sort((a, b) => a - b)
    assert.deepEqual(xs, [0, 0, frame.width, frame.width], `turns ${turns}: x`)
    assert.deepEqual(ys, [0, 0, frame.height, frame.height], `turns ${turns}: y`)
  }
})

test('a half turn maps each corner to its opposite', () => {
  const placed = pointInRotatedFrame(2, 100, 50, 0, 0)
  assert.deepEqual([Math.round(placed.x), Math.round(placed.y)], [100, 50])
})

test('angles normalise to (-180, 180]', () => {
  assert.equal(normalizeDegrees(0), 0)
  assert.equal(normalizeDegrees(90), 90)
  assert.equal(normalizeDegrees(180), 180)
  assert.equal(normalizeDegrees(181), -179)
  assert.equal(normalizeDegrees(270), -90)
  assert.equal(normalizeDegrees(-270), 90)
  assert.equal(normalizeDegrees(360), 0)
})

test('an arbitrary rotation uses the axis-aligned bounding box', () => {
  const frame = rotatedFrameSize(100, 50, Math.PI / 4)
  const expected = (150 * Math.SQRT2) / 2
  assert.ok(Math.abs(frame.width - expected) < 1e-9)
  assert.ok(Math.abs(frame.height - expected) < 1e-9)

  // A quarter turn is the familiar swap, even through the general path.
  assert.deepEqual(rotatedFrameSize(100, 50, Math.PI / 2), { width: 50, height: 100 })
})

test('the general placement matches the quarter-turn recipe', () => {
  for (const turns of [0, 1, 2, 3] as const) {
    const placement = rotatedPlacement((turns * Math.PI) / 2, 100, 50)
    assert.deepEqual(placement, sourcePlacement(turns, 100, 50))
  }
})

test('any rotation maps the four corners onto the frame edges', () => {
  const rotation = Math.PI / 6
  const frame = rotatedFrameSize(100, 50, rotation)
  const mapped = CORNERS(100, 50).map((corner) => pointInRotatedFrameAt(rotation, 100, 50, corner.x, corner.y))
  const xs = mapped.map((point) => point.x)
  const ys = mapped.map((point) => point.y)
  assert.ok(Math.abs(Math.min(...xs) - 0) < 1e-9)
  assert.ok(Math.abs(Math.max(...xs) - frame.width) < 1e-9)
  assert.ok(Math.abs(Math.min(...ys) - 0) < 1e-9)
  assert.ok(Math.abs(Math.max(...ys) - frame.height) < 1e-9)
})

test('the default crop is the whole turned frame', () => {
  assert.deepEqual(fullCrop(100, 50, 1), { x: 0, y: 0, width: 50, height: 100 })
})

test('a crop is kept inside the frame, never smaller than a pixel', () => {
  const frame = { width: 100, height: 50 }
  assert.deepEqual(clampCrop({ x: -10, y: -10, width: 40, height: 20 }, frame), { x: 0, y: 0, width: 40, height: 20 })
  assert.deepEqual(clampCrop({ x: 90, y: 40, width: 40, height: 20 }, frame), { x: 60, y: 30, width: 40, height: 20 })
  assert.deepEqual(clampCrop({ x: 0, y: 0, width: 0, height: 0 }, frame), { x: 0, y: 0, width: 1, height: 1 })
})

test('the square preset is the largest square that fits, centred', () => {
  const square = centredAspect({ width: 100, height: 50 }, 1)
  assert.deepEqual(square, { x: 25, y: 0, width: 50, height: 50 })
})

test('the strip preset is 4:1, the full width where it can be', () => {
  const strip = centredAspect({ width: 100, height: 50 }, 4)
  assert.deepEqual(strip, { x: 0, y: 12.5, width: 100, height: 25 })
})

test('fitting a ratio keeps the box inside the frame', () => {
  const frame = { width: 100, height: 50 }
  // A tall 1:1 request in a wide frame shrinks to the frame's height.
  const fitted = fitAspect({ x: 0, y: 0, width: 100, height: 50 }, 1, frame)
  assert.equal(fitted.width, 50)
  assert.equal(fitted.height, 50)
  assert.equal(fitted.x, 25)
})

test('the output scale honours the maximum edge, and never enlarges', () => {
  assert.equal(cropScale({ x: 0, y: 0, width: 4000, height: 2000 }, 2000), 0.5)
  assert.equal(cropScale({ x: 0, y: 0, width: 800, height: 600 }, 2000), 1)
  assert.equal(cropScale({ x: 0, y: 0, width: 800, height: 600 }, 400), 0.5)
})

test('a click on the displayed image maps to the source pixel under it', () => {
  const bounds = { left: 16, top: 369.25, width: 398, height: 298.5 }
  assert.deepEqual(pointInImage(16, 369.25, bounds, 480, 360), { x: 0, y: 0 })
  assert.deepEqual(pointInImage(215, 518.5, bounds, 480, 360), { x: 240, y: 180 })
  assert.deepEqual(pointInImage(16 + 398, 369.25 + 298.5, bounds, 480, 360), { x: 480, y: 360 })
})

test('a frame-relative crop resolves against the full-resolution source, not the preview', () => {
  // The cropper previews a 1500×2000 photo at 1050×1400 (maximumEdge 1400).
  // Its crop box is fractions of the preview frame; the saved crop must be
  // fractions of the source frame.
  const sourceFrame = { width: 1500, height: 2000 }
  const previewFrame = { width: 1050, height: 1400 }
  const full = { x: 0, y: 0, width: 1, height: 1 }
  assert.deepEqual(resolvePhotoCrop({ cropFraction: full }, sourceFrame), {
    x: 0,
    y: 0,
    width: 1500,
    height: 2000,
  })
  assert.deepEqual(cropFromFractions(full, previewFrame), { x: 0, y: 0, width: 1050, height: 1400 })

  const square = { x: 0.25, y: 0.1, width: 0.5, height: 0.4 }
  assert.deepEqual(resolvePhotoCrop({ cropFraction: square }, sourceFrame), {
    x: 375,
    y: 200,
    width: 750,
    height: 800,
  })
  assert.deepEqual(resolvePhotoCrop({ cropFraction: square }, previewFrame), {
    x: 262.5,
    y: 140,
    width: 525,
    height: 560,
  })
})

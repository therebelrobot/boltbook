/**
 * Crop and rotation geometry, kept pure so it is tested without a canvas
 * (v2-plan §13).
 *
 * The unit is a **rect in the rotated frame**: the crop is what the person drew
 * on the preview, and the preview is already turned the way they asked. Turning
 * the source into that frame is a placement (where the source's origin goes,
 * and how far it rotates), which the decoder replays on a canvas — no maths
 * duplicated between the preview and the upload.
 */

export interface CropRect {
  /** In rotated-source pixels. */
  x: number
  y: number
  width: number
  height: number
}

/** Clockwise quarter turns. */
export type QuarterTurns = 0 | 1 | 2 | 3

export interface Size {
  width: number
  height: number
}

/** A crop stated as fractions of the turned frame, independent of preview resolution. */
export interface FrameFraction {
  x: number
  y: number
  width: number
  height: number
}

/** Resolve a frame-relative crop into pixels of the given frame. */
export function cropFromFractions(fractions: FrameFraction, frame: Size): CropRect {
  return {
    x: fractions.x * frame.width,
    y: fractions.y * frame.height,
    width: fractions.width * frame.width,
    height: fractions.height * frame.height,
  }
}

export interface SourcePlacement {
  /** Where the source's top-left goes, in rotated-source pixels. */
  originX: number
  originY: number
  /** Clockwise rotation applied to the source, in radians. */
  rotation: number
}

/**
 * Canvas trig is close enough to exact at the quarter turns to leave dust
 * (cos 90° is 6.1e-17, not 0). Cleaning it keeps the quarter-turn frames and
 * corners exactly the integers the tests and the cache expect.
 */
const TRIG_EPSILON = 1e-12
const clean = (value: number): number => (Math.abs(value) < TRIG_EPSILON ? 0 : value)
const trig = (rotation: number): { cos: number; sin: number } => ({
  cos: clean(Math.cos(rotation)),
  sin: clean(Math.sin(rotation)),
})

/** A clockwise angle in degrees, normalised to (-180, 180]. */
export function normalizeDegrees(degrees: number): number {
  const value = ((degrees % 360) + 360) % 360
  return value > 180 ? value - 360 : value
}

/** The frame after turning: a quarter turn swaps the axes. */
export function rotatedSize(width: number, height: number, turns: QuarterTurns): Size {
  return rotatedFrameSize(width, height, (normalizeTurns(turns) * Math.PI) / 2)
}

/**
 * The axis-aligned frame a source occupies after any rotation. A quarter turn
 * is the familiar swap; an arbitrary angle is the bounding box, so rotating
 * never clips the photo.
 */
export function rotatedFrameSize(width: number, height: number, rotation: number): Size {
  const { cos, sin } = trig(rotation)
  const absCos = Math.abs(cos)
  const absSin = Math.abs(sin)
  return {
    width: width * absCos + height * absSin,
    height: width * absSin + height * absCos,
  }
}

export function normalizeTurns(turns: number): QuarterTurns {
  return (((Math.round(turns) % 4) + 4) % 4) as QuarterTurns
}

/**
 * Where to place the unrotated source so its centre sits at the frame's centre.
 * The quarter turns are the familiar canvas recipe; the general form also
 * handles an arbitrary angle.
 */
export function rotatedPlacement(rotation: number, sourceWidth: number, sourceHeight: number): SourcePlacement {
  const frame = rotatedFrameSize(sourceWidth, sourceHeight, rotation)
  const { cos, sin } = trig(rotation)
  const halfWidth = sourceWidth / 2
  const halfHeight = sourceHeight / 2
  return {
    originX: frame.width / 2 - (halfWidth * cos - halfHeight * sin),
    originY: frame.height / 2 - (halfWidth * sin + halfHeight * cos),
    rotation,
  }
}

/** The quarter-turn form of `rotatedPlacement`, kept for existing callers. */
export function sourcePlacement(turns: QuarterTurns, sourceWidth: number, sourceHeight: number): SourcePlacement {
  return rotatedPlacement((normalizeTurns(turns) * Math.PI) / 2, sourceWidth, sourceHeight)
}

/** A source pixel's place in the rotated frame — the inverse the tests use. */
export function pointInRotatedFrameAt(
  rotation: number,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
): { x: number; y: number } {
  const placement = rotatedPlacement(rotation, sourceWidth, sourceHeight)
  const { cos, sin } = trig(rotation)
  return {
    x: placement.originX + x * cos - y * sin,
    y: placement.originY + x * sin + y * cos,
  }
}

/** The quarter-turn form of `pointInRotatedFrameAt`, kept for existing tests. */
export function pointInRotatedFrame(
  turns: QuarterTurns,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
): { x: number; y: number } {
  return pointInRotatedFrameAt((normalizeTurns(turns) * Math.PI) / 2, sourceWidth, sourceHeight, x, y)
}

/** The whole frame — the crop a person gets before touching anything. */
export function fullCrop(width: number, height: number, turns: QuarterTurns): CropRect {
  const size = rotatedSize(width, height, turns)
  return { x: 0, y: 0, width: size.width, height: size.height }
}

/** Keep a rect inside the frame, never smaller than a pixel. */
export function clampCrop(rect: CropRect, frame: Size): CropRect {
  const width = Math.max(1, Math.min(rect.width, frame.width))
  const height = Math.max(1, Math.min(rect.height, frame.height))
  const x = Math.max(0, Math.min(rect.x, frame.width - width))
  const y = Math.max(0, Math.min(rect.y, frame.height - height))
  return { x, y, width, height }
}

/**
 * The largest rect of `aspect` (width ÷ height) that fits the frame, centred —
 * what the Square and Strip presets select.
 */
export function centredAspect(frame: Size, aspect: number): CropRect {
  const frameAspect = frame.width / frame.height
  if (aspect >= frameAspect) {
    const width = frame.width
    const height = width / aspect
    return { x: 0, y: (frame.height - height) / 2, width, height }
  }
  const height = frame.height
  const width = height * aspect
  return { x: (frame.width - width) / 2, y: 0, width, height }
}

/** Fit a rect to `aspect`, growing or shrinking from its centre, then clamp. */
export function fitAspect(rect: CropRect, aspect: number, frame: Size): CropRect {
  const centreX = rect.x + rect.width / 2
  const centreY = rect.y + rect.height / 2
  let width = rect.width
  let height = width / aspect
  if (height > rect.height) {
    height = rect.height
    width = height * aspect
  }
  return clampCrop({ x: centreX - width / 2, y: centreY - height / 2, width, height }, frame)
}

/** The scale from rotated-source pixels to output pixels, honouring a max edge. */
export function cropScale(crop: CropRect, maximumEdge: number): number {
  const longest = Math.max(crop.width, crop.height)
  return longest <= 0 ? 1 : Math.min(1, maximumEdge / longest)
}

/** A click in a displayed image's bounding box, as a pixel in the image itself. */
export function pointInImage(
  clientX: number,
  clientY: number,
  bounds: { left: number; top: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
): { x: number; y: number } {
  return {
    x: Math.floor(((clientX - bounds.left) / bounds.width) * imageWidth),
    y: Math.floor(((clientY - bounds.top) / bounds.height) * imageHeight),
  }
}

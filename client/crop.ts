/**
 * Crop and quarter-turn geometry, kept pure so it is tested without a canvas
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

export interface SourcePlacement {
  /** Where the source's top-left goes, in rotated-source pixels. */
  originX: number
  originY: number
  /** Clockwise rotation applied to the source, in radians. */
  rotation: number
}

/** The frame after turning: a quarter turn swaps the axes. */
export function rotatedSize(width: number, height: number, turns: QuarterTurns): Size {
  return turns % 2 === 1 ? { width: height, height: width } : { width, height }
}

export function normalizeTurns(turns: number): QuarterTurns {
  return (((Math.round(turns) % 4) + 4) % 4) as QuarterTurns
}

/**
 * Where to place the unrotated source so it fills the rotated frame, for each
 * quarter turn. The four cases are the standard canvas recipe; expressing them
 * once is what keeps the preview and the upload in step.
 */
export function sourcePlacement(turns: QuarterTurns, sourceWidth: number, sourceHeight: number): SourcePlacement {
  switch (normalizeTurns(turns)) {
    case 1:
      return { originX: sourceHeight, originY: 0, rotation: Math.PI / 2 }
    case 2:
      return { originX: sourceWidth, originY: sourceHeight, rotation: Math.PI }
    case 3:
      return { originX: 0, originY: sourceWidth, rotation: (3 * Math.PI) / 2 }
    default:
      return { originX: 0, originY: 0, rotation: 0 }
  }
}

/** A source pixel's place in the rotated frame — the inverse the tests use. */
export function pointInRotatedFrame(
  turns: QuarterTurns,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
): { x: number; y: number } {
  const placement = sourcePlacement(turns, sourceWidth, sourceHeight)
  const cos = Math.cos(placement.rotation)
  const sin = Math.sin(placement.rotation)
  return {
    x: placement.originX + x * cos - y * sin,
    y: placement.originY + x * sin + y * cos,
  }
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

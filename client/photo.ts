/**
 * Downscale before upload, and strip EXIF by re-encoding.
 *
 * Drawing the image through a canvas and encoding it again discards all
 * metadata — including the GPS tag a phone camera writes — which is why the
 * strip happens here rather than on the server (docs/technical-design.md §7).
 *
 * Decoding is tried two ways: `createImageBitmap` first, then an `<img>`. Some
 * browsers can *display* a HEIC photo (what an iPhone hands over) but refuse it
 * in `createImageBitmap`, so the fallback is what makes a camera roll work at
 * all. If both fail the message says so, rather than surfacing a decode error.
 */

import {
  cropFromFractions,
  cropScale,
  normalizeTurns,
  rotatedFrameSize,
  rotatedPlacement,
  type CropRect,
  type FrameFraction,
  type QuarterTurns,
  type Size,
} from './crop'

export interface PreparedPhoto {
  blob: Blob
  widthPx: number
  heightPx: number
}

/** Crop and rotation are applied in the *same* re-encode as the downscale. */
export interface PreparePhotoOptions {
  crop?: CropRect | null
  /**
   * Crop as fractions of the turned source frame. Use this when the box came
   * from a downscaled preview, whose pixels are not source pixels.
   */
  cropFraction?: FrameFraction | null
  /** Clockwise quarter turns; kept for callers that think in 90° steps. */
  turns?: QuarterTurns
  /** An additional clockwise angle in degrees, on top of `turns`. */
  rotationDegrees?: number
  maximumEdge?: number
  quality?: number
}

/** Resolve an explicit source-pixel crop or a frame-relative one. */
export function resolvePhotoCrop(
  options: Pick<PreparePhotoOptions, 'crop' | 'cropFraction'>,
  frame: Size,
): CropRect {
  if (options.crop) return options.crop
  if (options.cropFraction) return cropFromFractions(options.cropFraction, frame)
  return { x: 0, y: 0, width: frame.width, height: frame.height }
}

interface DecodedImage {
  width: number
  height: number
  draw(context: CanvasRenderingContext2D, width: number, height: number): void
  release(): void
}

async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (context, width, height) => context.drawImage(bitmap, 0, 0, width, height),
        release: () => bitmap.close(),
      }
    } catch {
      // Fall through: the browser may still be able to render it in an <img>.
    }
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('decode failed'))
      element.src = objectUrl
    })
    return {
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      draw: (context, width, height) => context.drawImage(image, 0, 0, width, height),
      release: () => URL.revokeObjectURL(objectUrl),
    }
  } catch {
    URL.revokeObjectURL(objectUrl)
    throw new Error('That image could not be read. Try a JPEG or PNG.')
  }
}

/**
 * One decode, one encode. Crop, rotation, downscale and the EXIF strip all
 * happen in this single pass, so the photo is never compressed twice
 * (v2-plan §13). The browser already applied EXIF orientation when decoding, so
 * a phone photo arrives upright and the manual rotation is from there.
 */
export async function preparePhoto(file: Blob, options: PreparePhotoOptions = {}): Promise<PreparedPhoto> {
  const maximumEdge = options.maximumEdge ?? 2000
  const quality = options.quality ?? 0.8
  const turns = normalizeTurns(options.turns ?? 0)
  const rotation = (turns * Math.PI) / 2 + ((options.rotationDegrees ?? 0) * Math.PI) / 180
  const decoded = await decodeImage(file)
  try {
    const frame = rotatedFrameSize(decoded.width, decoded.height, rotation)
    const crop = resolvePhotoCrop(options, frame)
    const scale = cropScale(crop, maximumEdge)
    const widthPx = Math.max(1, Math.round(crop.width * scale))
    const heightPx = Math.max(1, Math.round(crop.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = widthPx
    canvas.height = heightPx
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser cannot prepare images.')

    const placement = rotatedPlacement(rotation, decoded.width, decoded.height)
    context.scale(scale, scale)
    context.translate(-crop.x, -crop.y)
    context.translate(placement.originX, placement.originY)
    context.rotate(placement.rotation)
    // Draw at natural size: the context transform does the scaling, so the
    // rotation happens on the full-resolution source rather than a shrunk copy.
    decoded.draw(context, decoded.width, decoded.height)

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob) throw new Error('Could not encode the photo.')
    // Some builds hand back a blob with an empty type; the server needs one.
    const typed = blob.type === '' ? blob.slice(0, blob.size, 'image/jpeg') : blob
    return { blob: typed, widthPx, heightPx }
  } finally {
    decoded.release()
  }
}

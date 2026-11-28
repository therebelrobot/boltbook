import { nearestColourName } from '../shared/colour'
import { quantise, samplePixels, type Rgb } from './quantise'
import { preparePhoto } from './photo'
import { applyGains, NEUTRAL_GAINS, type WhiteBalanceGains } from './whiteBalance'

/**
 * Reading the colours out of a photo, in the browser (v2-plan §18).
 *
 * The photo is downscaled to a working size first — colour does not need
 * resolution, and a phone original is 12 megapixels of it — then sampled and
 * quantised. Nothing leaves the box: the pixels never leave this function.
 *
 * The result is a **proposal**. The person keeps, renames or drops each key;
 * nothing is saved until they say so.
 */

export interface ColourProposal {
  hex: string
  share: number
  /** The nearest word from the built-in vocabulary — a suggestion, not a label. */
  name: string
}

export interface SampledColours {
  colours: ColourProposal[]
  widthPx: number
  heightPx: number
}

const WORKING_EDGE = 480
/** Enough pixels to be honest about the colours, few enough to stay quick. */
const SAMPLE_LIMIT = 6000
/**
 * A key that covers less than this is not a colour of the cloth — it is the
 * edge between two bands, or JPEG ringing. Re-encoding introduces them on every
 * hard border, and they read as 0% of the photo.
 */
const MINIMUM_SHARE = 0.02

async function pixelsOf(blob: Blob): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const working = await preparePhoto(blob, { maximumEdge: WORKING_EDGE })
  const url = URL.createObjectURL(working.blob)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('Could not read that photo.'))
      element.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('This browser cannot read colours from a photo.')
    context.drawImage(image, 0, 0)
    return { data: context.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The colours in a photo, most-covered first, named from the vocabulary. */
export async function readColours(blob: Blob, count = 6, gains: WhiteBalanceGains = NEUTRAL_GAINS): Promise<SampledColours> {
  const { data, width, height } = await pixelsOf(blob)
  const pixels: Rgb[] = []
  for (let index = 0; index < data.length; index += 4) {
    // A transparent pixel is not a colour; skip it rather than reading black.
    if (data[index + 3]! < 128) continue
    // The gains are what the person sees on screen, so the swatch agrees with
    // the picture rather than with the raw bytes (v2-plan §21).
    pixels.push(applyGains([data[index]!, data[index + 1]!, data[index + 2]!], gains))
  }
  const colours = quantise(samplePixels(pixels, SAMPLE_LIMIT), count)
    .filter((colour) => colour.share >= MINIMUM_SHARE)
    .map((colour) => ({
      hex: colour.hex,
      share: colour.share,
      name: nearestColourName(colour.hex) ?? '',
    }))
  return { colours, widthPx: width, heightPx: height }
}

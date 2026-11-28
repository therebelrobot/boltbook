import type { Rgb } from './quantise'

/**
 * White balance, as three channel multipliers (v2-plan §21).
 *
 * A phone photo's white balance is unknown, which is why a swatch is a memory
 * aid — and why two photos of one linen can look like two different linens.
 * The correction is stored as **gains, never as re-encoded bytes**: the original
 * stays the evidence, undo is free, and no image engine runs on the server.
 *
 * The maths is pure and here, so the preview, the saved values and the swatch
 * reader all agree; they are the same numbers applied to the same pixels.
 */

export interface WhiteBalanceGains {
  red: number
  green: number
  blue: number
}

export const NEUTRAL_GAINS: WhiteBalanceGains = { red: 1, green: 1, blue: 1 }

export interface WhiteBalanceInput {
  /** −1 cooling to +1 warming. */
  temperature: number
  /** −1 magenta to +1 green. */
  tint: number
  /** 0.5 dim to 2 bright. */
  exposure: number
}

export const DEFAULT_WHITE_BALANCE: WhiteBalanceInput = { temperature: 0, tint: 0, exposure: 1 }

const clampGain = (value: number): number => Math.min(4, Math.max(0.25, value))

/**
 * Sliders to channel gains. Warming lifts red and lowers blue; tint pushes
 * green against magenta; exposure scales all three, which is why it is the only
 * one that changes brightness without changing hue.
 */
export function gainsFrom(input: WhiteBalanceInput): WhiteBalanceGains {
  const temperature = Math.max(-1, Math.min(1, input.temperature))
  const tint = Math.max(-1, Math.min(1, input.tint))
  const exposure = Math.min(2, Math.max(0.5, input.exposure))
  return {
    red: clampGain(exposure * (1 + temperature * 0.35) * (1 - tint * 0.12)),
    green: clampGain(exposure * (1 + tint * 0.25)),
    blue: clampGain(exposure * (1 - temperature * 0.35) * (1 - tint * 0.12)),
  }
}

/**
 * Slider positions from stored gains. Feeding a tapped neutral back through the
 * sliders is what makes "pick a neutral" a proposal the person can then adjust,
 * rather than a value they cannot see or nudge.
 */
export function inputFromGains(gains: WhiteBalanceGains): WhiteBalanceInput {
  const exposure = Math.min(2, Math.max(0.5, (gains.red + gains.green + gains.blue) / 3))
  const redBlue = gains.red + gains.blue
  const temperature = redBlue === 0 ? 0 : Math.min(1, Math.max(-1, (2 * exposure * (gains.red - gains.blue)) / (0.7 * redBlue)))
  const tint = Math.min(1, Math.max(-1, (gains.green / exposure - 1) / 0.25))
  return { temperature, tint, exposure }
}

/** Whether these gains do nothing — the renderer skips a filter for them. */
export function isNeutral(gains: WhiteBalanceGains): boolean {
  return Math.abs(gains.red - 1) < 0.001 && Math.abs(gains.green - 1) < 0.001 && Math.abs(gains.blue - 1) < 0.001
}

/** Apply the gains to one pixel, clamped to the byte range. */
export function applyGains(rgb: Rgb, gains: WhiteBalanceGains): Rgb {
  const clamp = (value: number): number => Math.min(255, Math.max(0, Math.round(value)))
  return [clamp(rgb[0] * gains.red), clamp(rgb[1] * gains.green), clamp(rgb[2] * gains.blue)]
}

/**
 * Grey-point: the gains that make a tapped pixel neutral. The sample's channels
 * are lifted or lowered to its own mean, which is the assumption a grey card
 * would make precise.
 */
export function neutralGains(sample: Rgb): WhiteBalanceGains {
  const [red, green, blue] = sample
  const mean = (red + green + blue) / 3
  // A black or blown-out sample says nothing about white; leave it alone.
  if (mean < 8 || Math.min(red, green, blue) === 0) return NEUTRAL_GAINS
  return { red: clampGain(mean / red), green: clampGain(mean / green), blue: clampGain(mean / blue) }
}

/**
 * Grey world: assume the whole frame averages to neutral. The labelled fallback
 * when nobody has tapped a patch — a suggestion, exactly like the tapped one.
 */
export function greyWorldGains(pixels: ReadonlyArray<Rgb>): WhiteBalanceGains {
  if (pixels.length === 0) return NEUTRAL_GAINS
  let red = 0
  let green = 0
  let blue = 0
  for (const pixel of pixels) {
    red += pixel[0]
    green += pixel[1]
    blue += pixel[2]
  }
  return neutralGains([red / pixels.length, green / pixels.length, blue / pixels.length])
}

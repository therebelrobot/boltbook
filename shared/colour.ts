/**
 * Colour, compared the way a person means it (v2-plan §18).
 *
 * A hex value is the only form of colour a filter can use, and matching by hex
 * string would need the exact byte. So near colour is measured in **OKLab**,
 * which is built for perceptual distance: two greens a person calls the same
 * green are close there, where sRGB would put them a third of the cube apart.
 *
 * This module is the single definition of that distance — the server's `?colour=`
 * filter and the client's name autofill both call it, so "near" means one thing.
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

export interface Oklab {
  l: number
  a: number
  b: number
}

/** `#rrggbb`, any case, no shorthand. Normalised to lower case on the way in. */
export function normaliseHex(value: string): string | null {
  const trimmed = value.trim()
  if (!/^#[0-9a-fA-F]{6}$/.test(trimmed)) return null
  return trimmed.toLowerCase()
}

export function hexToRgb(hex: string): Rgb | null {
  const normalised = normaliseHex(hex)
  if (!normalised) return null
  return {
    r: parseInt(normalised.slice(1, 3), 16),
    g: parseInt(normalised.slice(3, 5), 16),
    b: parseInt(normalised.slice(5, 7), 16),
  }
}

/** sRGB → linear light: the transfer function, not a gamma approximation. */
function linearise(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

/** Ottosson's OKLab conversion, via LMS. */
export function rgbToOklab(rgb: Rgb): Oklab {
  const r = linearise(rgb.r)
  const g = linearise(rgb.g)
  const b = linearise(rgb.b)

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)

  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

export function hexToOklab(hex: string): Oklab | null {
  const rgb = hexToRgb(hex)
  return rgb ? rgbToOklab(rgb) : null
}

/** Euclidean distance in OKLab. Around 0.02 is a just-noticeable difference. */
export function deltaE(a: Oklab, b: Oklab): number {
  return Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b)
}

/** Distance between two hex colours, or null when either is not a colour. */
export function hexDistance(a: string, b: string): number | null {
  const left = hexToOklab(a)
  const right = hexToOklab(b)
  return left && right ? deltaE(left, right) : null
}

/**
 * A small, dependency-free vocabulary for naming a swatch. Sewing words, with an
 * anchor each — enough that a read colour arrives with a word the person
 * recognises, and the name is still theirs to change.
 */
export const COLOUR_NAMES: ReadonlyArray<{ name: string; hex: string }> = [
  { name: 'black', hex: '#141414' },
  { name: 'charcoal', hex: '#3a3a3a' },
  { name: 'grey', hex: '#8c8c8c' },
  { name: 'silver', hex: '#c9c9c9' },
  { name: 'white', hex: '#f7f7f7' },
  { name: 'ivory', hex: '#f2ecd9' },
  { name: 'beige', hex: '#d9cbb0' },
  { name: 'sand', hex: '#d7c39a' },
  { name: 'camel', hex: '#b08c5a' },
  { name: 'tan', hex: '#c08a55' },
  { name: 'brown', hex: '#6b4a2f' },
  { name: 'rust', hex: '#9c4a2a' },
  { name: 'red', hex: '#b23a34' },
  { name: 'burgundy', hex: '#6d1f2b' },
  { name: 'pink', hex: '#e39aa9' },
  { name: 'blush', hex: '#efc9c4' },
  { name: 'orange', hex: '#e07a2c' },
  { name: 'mustard', hex: '#c99a2e' },
  { name: 'yellow', hex: '#e8d24a' },
  { name: 'olive', hex: '#6f7247' },
  { name: 'green', hex: '#4e7a4a' },
  { name: 'sage', hex: '#9caf88' },
  { name: 'teal', hex: '#2e6f6a' },
  { name: 'blue', hex: '#3a5e9a' },
  { name: 'denim', hex: '#4a6b8a' },
  { name: 'navy', hex: '#232b45' },
  { name: 'indigo', hex: '#3b3e63' },
  { name: 'lavender', hex: '#a99ac7' },
  { name: 'purple', hex: '#6b4a7a' },
  { name: 'lilac', hex: '#c7b4d6' },
]

/** The nearest vocabulary word, or null when the value is not a colour. */
export function nearestColourName(hex: string): string | null {
  const target = hexToOklab(hex)
  if (!target) return null
  let best: { name: string; distance: number } | null = null
  for (const entry of COLOUR_NAMES) {
    const reference = hexToOklab(entry.hex)
    if (!reference) continue
    const distance = deltaE(target, reference)
    if (!best || distance < best.distance) best = { name: entry.name, distance }
  }
  return best?.name ?? null
}

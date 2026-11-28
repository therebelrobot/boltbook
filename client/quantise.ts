/**
 * Reading the colours out of a photo (v2-plan §18).
 *
 * Deterministic k-means, seeded by farthest-point and then **snapped back to a
 * real pixel**: a centroid can land between two colours that are both in the
 * image, and a swatch naming that blend would name a colour the cloth does not
 * have. Median cut was tried first and merged two patches into a blend on the
 * simplest possible case — three flat colours, a third each.
 *
 * Distances are OKLab (`shared/colour.ts`), so "close" means close to a person,
 * not close in the sRGB cube.
 *
 * Pure, on plain pixel arrays, so it is tested without a canvas; the caller
 * samples the image and hands the pixels in.
 */

import { deltaE, hexDistance, rgbToOklab, type Oklab } from '../shared/colour'

export type Rgb = [number, number, number]

export interface QuantisedColour {
  /** `#rrggbb`, lower case. */
  hex: string
  /** The share of sampled pixels this colour covers, 0–1. */
  share: number
}

const toHex = (rgb: Rgb): string =>
  `#${rgb.map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0')).join('')}`

/** Keep at most `maximum` pixels, evenly spaced — sampling, not truncation. */
export function samplePixels<T>(pixels: readonly T[], maximum: number): T[] {
  if (maximum <= 0 || pixels.length === 0) return []
  if (pixels.length <= maximum) return [...pixels]
  const step = Math.ceil(pixels.length / maximum)
  const sampled: T[] = []
  for (let index = 0; index < pixels.length; index += step) sampled.push(pixels[index]!)
  return sampled
}

const meanLab = (points: readonly Oklab[]): Oklab => {
  const total = points.reduce((sum, point) => ({ l: sum.l + point.l, a: sum.a + point.a, b: sum.b + point.b }), {
    l: 0,
    a: 0,
    b: 0,
  })
  return { l: total.l / points.length, a: total.a / points.length, b: total.b / points.length }
}

/**
 * Up to `count` colours, most-covered first. Fewer when the image has fewer —
 * asking for five keys from one flat patch returns one, not five copies.
 */
export function quantise(pixels: readonly Rgb[], count: number): QuantisedColour[] {
  if (pixels.length === 0 || count <= 0) return []
  const total = pixels.length
  const labs = pixels.map((pixel) => rgbToOklab({ r: pixel[0], g: pixel[1], b: pixel[2] }))

  // Farthest-point seeding: the first pixel, then whichever is furthest from
  // everything chosen so far. Deterministic, and it spreads the starts out.
  const seeds: number[] = [0]
  while (seeds.length < Math.min(count, total)) {
    let best = -1
    let bestDistance = 1e-9
    for (let index = 0; index < total; index += 1) {
      let nearest = Number.POSITIVE_INFINITY
      for (const seed of seeds) nearest = Math.min(nearest, deltaE(labs[index]!, labs[seed]!))
      if (nearest > bestDistance) {
        best = index
        bestDistance = nearest
      }
    }
    if (best === -1) break
    seeds.push(best)
  }

  let centres = seeds.map((index) => labs[index]!)
  let assignment = new Array<number>(total).fill(0)

  for (let iteration = 0; iteration < 8; iteration += 1) {
    const next = new Array<number>(total).fill(0)
    for (let index = 0; index < total; index += 1) {
      let best = 0
      let bestDistance = Number.POSITIVE_INFINITY
      for (const [centreIndex, centre] of centres.entries()) {
        const distance = deltaE(labs[index]!, centre)
        if (distance < bestDistance) {
          bestDistance = distance
          best = centreIndex
        }
      }
      next[index] = best
    }
    const changed = next.some((value, index) => value !== assignment[index])
    assignment = next
    centres = centres.map((centre, centreIndex) => {
      const members = labs.filter((_, index) => assignment[index] === centreIndex)
      return members.length > 0 ? meanLab(members) : centre
    })
    if (!changed) break
  }

  // Snap each centre to a real pixel of its own cluster: the medoid. A mean can
  // sit between two colours; a swatch may not.
  const byHex = new Map<string, { hex: string; pixels: number }>()
  for (const [centreIndex, centre] of centres.entries()) {
    const members: number[] = []
    for (let index = 0; index < total; index += 1) if (assignment[index] === centreIndex) members.push(index)
    if (members.length === 0) continue
    let medoid = members[0]!
    let bestDistance = Number.POSITIVE_INFINITY
    for (const index of members) {
      const distance = deltaE(labs[index]!, centre)
      if (distance < bestDistance) {
        bestDistance = distance
        medoid = index
      }
    }
    const hex = toHex(pixels[medoid]!)
    const existing = byHex.get(hex)
    if (existing) existing.pixels += members.length
    else byHex.set(hex, { hex, pixels: members.length })
  }

  // Sampling noise makes a flat patch into several near-identical keys. Anything
  // within a just-noticeable difference is the same colour to a person, so those
  // fold into one rather than filling the strip with five greys.
  const merged: Array<{ hex: string; pixels: number }> = []
  for (const entry of [...byHex.values()].sort((left, right) => right.pixels - left.pixels)) {
    const neighbour = merged.find((existing) => (hexDistance(existing.hex, entry.hex) ?? 1) < 0.02)
    if (neighbour) neighbour.pixels += entry.pixels
    else merged.push({ hex: entry.hex, pixels: entry.pixels })
  }

  return merged
    .map((entry) => ({ hex: entry.hex, share: entry.pixels / total }))
    .sort((left, right) => right.share - left.share)
}

/**
 * Reading a pattern's details out of a web page (v2-plan §19).
 *
 * Pure, and tested against saved fixtures — the suite makes no network calls.
 * Structured data first (JSON-LD `Product` / `CreativeWork`), then a
 * conservative pass over `<meta>` tags. **No DOM parser and no dependency**: a
 * regex pass over the markup finds what it needs, and anything it cannot find
 * is simply left empty rather than guessed.
 *
 * The raw HTML is never kept. The suggestion is what gets stored.
 */

import type { UrlPatternSuggestion } from '../shared/model'

export interface UrlSuggestion extends UrlPatternSuggestion {}

const clean = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed === '' ? null : trimmed
}

const firstString = (value: unknown): string | null => {
  if (typeof value === 'string') return clean(value)
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstString(entry)
      if (found) return found
    }
  }
  return null
}

/** The JSON-LD blocks in a page, as parsed objects. */
export function jsonLdBlocks(html: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = []
  const pattern = /<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  for (const match of html.matchAll(pattern)) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as unknown
      // A block may be an object, an array, or a @graph of them.
      const items = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of items) {
        if (item && typeof item === 'object') {
          const record = item as Record<string, unknown>
          if (Array.isArray(record['@graph'])) {
            for (const nested of record['@graph']) {
              if (nested && typeof nested === 'object') blocks.push(nested as Record<string, unknown>)
            }
          } else {
            blocks.push(record)
          }
        }
      }
    } catch {
      // A malformed block is skipped, not fatal: the meta pass may still work.
    }
  }
  return blocks
}

const TYPE_NAMES = (record: Record<string, unknown>): string[] => {
  const type = record['@type']
  if (typeof type === 'string') return [type.toLowerCase()]
  if (Array.isArray(type)) return type.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.toLowerCase())
  return []
}

const isPatternType = (record: Record<string, unknown>): boolean =>
  TYPE_NAMES(record).some((type) =>
    ['product', 'creativework', 'individualproduct', 'productmodel', 'book', 'publicationissue', 'softwareapplication'].includes(type),
  )

/** The `<meta>` tags of a page, as name/content pairs. */
export function metaTags(html: string): Array<{ name: string; content: string }> {
  const tags: Array<{ name: string; content: string }> = []
  const pattern = /<meta\s+([^>]*)>/gi
  for (const match of html.matchAll(pattern)) {
    const attributes = match[1] ?? ''
    const name = /\b(?:name|property|itemprop)\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1]
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(attributes)?.[1]
    if (name && content !== undefined) tags.push({ name: name.toLowerCase(), content })
  }
  return tags
}

const metaValue = (tags: Array<{ name: string; content: string }>, names: readonly string[]): string | null => {
  for (const name of names) {
    const found = tags.find((tag) => tag.name === name)
    if (found) {
      const cleaned = clean(found.content)
      if (cleaned) return cleaned
    }
  }
  return null
}

const titleOf = (html: string): string | null => {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  return clean(title?.replace(/<[^>]+>/g, ''))
}

/** The size range in a line of text, if it has one. */
export function findSizeRange(text: string): { min: string | null; max: string | null } {
  const match = text.match(
    /\b(?:sizes?|misses)\b[^0-9A-Za-z]{0,12}([0-9]{1,2}|[A-Z]{1,3})\s*(?:-|–|—|to|thru)\s*([0-9]{1,2}|[A-Z]{1,3})/i,
  )
  if (!match?.[1] || !match[2]) return { min: null, max: null }
  const normalise = (value: string): string => (/^[0-9]+$/.test(value) ? value : value.toUpperCase())
  return { min: normalise(match[1]), max: normalise(match[2]) }
}

/**
 * A year, if the text says one. A four-digit number is not automatically a
 * year — "size 2019" is a size — so a year needs either a year word near it
 * ("designed in 2020", "released 2021") or a line of its own that is not
 * talking about measurements.
 */
export function findYear(text: string): number | null {
  const explicit = text.match(
    /\b(?:year|released|published|designed|copyright|since|©)\D{0,12}\b((?:19[5-9]|20[0-4])\d)\b/i,
  )
  if (explicit?.[1]) return Number(explicit[1])

  for (const line of text.split('\n')) {
    if (/\b(?:sizes?|bust|waist|hip|measurements?)\b/i.test(line)) continue
    const match = line.match(/\b((?:19[5-9]|20[0-4])\d)\b/)
    if (match?.[1]) return Number(match[1])
  }
  return null
}

/**
 * The suggestion from a page's markup. Structured data wins over meta tags,
 * and meta tags win over the title; a field nothing mentions is left null.
 */
export function extractFromHtml(html: string, url: string): UrlSuggestion {
  const tags = metaTags(html)
  const blocks = jsonLdBlocks(html).filter(isPatternType)
  const block = blocks[0] ?? {}

  const name =
    firstString(block.name) ??
    metaValue(tags, ['og:title', 'twitter:title', 'title']) ??
    titleOf(html)
  const brand =
    firstString(block.brand) ??
    (typeof block.brand === 'object' && block.brand !== null
      ? firstString((block.brand as Record<string, unknown>).name)
      : null) ??
    metaValue(tags, ['og:brand', 'brand', 'product:brand', 'twitter:site'])
  const number =
    firstString(block.sku) ??
    firstString(block.mpn) ??
    firstString(block.identifier) ??
    metaValue(tags, ['product:retailer_item_id', 'sku', 'mpn', 'product:id'])
  const description =
    firstString(block.description) ??
    metaValue(tags, ['og:description', 'description', 'twitter:description'])

  const haystack = [name, description, metaValue(tags, ['og:description'])].filter(Boolean).join('\n')
  const sizes = findSizeRange(haystack)
  const year = findYear(haystack)

  const category =
    firstString(block.category) ??
    metaValue(tags, ['product:category', 'og:category', 'article:section'])

  return {
    name,
    brand,
    number,
    year,
    category,
    linkUrl: url,
    format: 'other',
    sizeMin: sizes.min,
    sizeMax: sizes.max,
  }
}

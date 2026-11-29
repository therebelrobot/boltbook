import { parseEnvelope, type EnvelopeSuggestion } from './envelope'
import type { UrlPatternSuggestion } from '../shared/model'

/**
 * Pattern capture: one suggestion shape, two extractors (v2-plan §20, issue #28).
 *
 * A pattern starts from **a photo or a PDF**. Both are read on the device and
 * both fill the same review sheet, so a later extractor — a URL
 * ([#15](https://github.com/therebelrobot/boltbook/issues/15)), a model
 * ([#16](https://github.com/therebelrobot/boltbook/issues/16)) — is a third and
 * fourth caller of one shape, not a second form.
 *
 * The PDF's own text is read, never its artwork: a pattern chart is drawings and
 * a size table, and guessing a view letter off a drawing would be worse than an
 * empty field.
 */

export type CaptureSource = 'photo' | 'pdf'

/** How many pages of a PDF are read. The cover, then the first two inside. */
export const PDF_PAGES_READ = 3

/**
 * A page needs this many characters to be worth reading. A cover page with two
 * words is a logo, not the pattern's details.
 */
const TENABLE_CHARACTERS = 12

/** The text of a PDF's first pages, as one block. */
export function pagesToText(pages: readonly string[]): string {
  return pages.map((page) => page.trim()).filter((page) => page !== '').join('\n\n')
}

/**
 * The first page with enough text wins; if no page has any, everything read is
 * used. A cover that says only the designer's name should not hide the details
 * on page two.
 */
export function firstTenableText(pages: readonly string[]): string {
  const tenable = pages.find((page) => page.trim().length >= TENABLE_CHARACTERS)
  return tenable ?? pagesToText(pages)
}

/**
 * The suggestion from a PDF's text. The format is known — it is a PDF — so it
 * is not guessed from the text the way an envelope's is.
 */
export function suggestionFromPdf(text: string): EnvelopeSuggestion {
  const suggestion = parseEnvelope(text)
  return { ...suggestion, format: 'pdf' }
}

/**
 * How much of the form the text filled, as a percentage. There is no OCR
 * confidence for a PDF, so this counts the fields that were found rather than
 * inventing a number — and the review sheet says plainly that every field is
 * worth checking.
 */
export function pdfCoverage(suggestion: EnvelopeSuggestion): number {
  const fields = [suggestion.brand, suggestion.number, suggestion.name, suggestion.sizeMin, suggestion.category]
  const found = fields.filter((field) => field !== null && field !== '').length
  return Math.round((found / fields.length) * 100)
}

/** The fields a suggestion fills, as the shape the pattern form takes. */
export function suggestionToPattern(suggestion: EnvelopeSuggestion): Record<string, unknown> {
  return {
    name: suggestion.name ?? '',
    brand: suggestion.brand ?? null,
    number: suggestion.number ?? null,
    format: suggestion.format,
    category: suggestion.category ?? null,
    sizeMin: suggestion.sizeMin ?? null,
    sizeMax: suggestion.sizeMax ?? null,
    difficulty: null,
    year: null,
    triedAndTrue: false,
    linkUrl: null,
    notes: null,
    tags: [],
  }
}

/**
 * A URL's suggestion, as the pattern form takes it — the same shape the photo
 * and the PDF produce, so the review sheet is one sheet.
 */
export function urlSuggestionToPattern(suggestion: UrlPatternSuggestion): Record<string, unknown> {
  return {
    name: suggestion.name ?? '',
    brand: suggestion.brand ?? null,
    number: suggestion.number ?? null,
    format: suggestion.format ?? 'other',
    category: suggestion.category ?? null,
    sizeMin: suggestion.sizeMin ?? null,
    sizeMax: suggestion.sizeMax ?? null,
    difficulty: null,
    year: suggestion.year ?? null,
    triedAndTrue: false,
    linkUrl: suggestion.linkUrl,
    notes: null,
    tags: [],
  }
}

/** How much of the form a URL's page filled, as a percentage — the honest count. */
export function urlCoverage(suggestion: UrlPatternSuggestion): number {
  const fields = [suggestion.name, suggestion.brand, suggestion.number, suggestion.category]
  const found = fields.filter((field) => field !== null && field !== '').length
  return Math.round((found / fields.length) * 100)
}

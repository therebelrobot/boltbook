import test from 'node:test'
import assert from 'node:assert/strict'
import {
  firstTenableText,
  pagesToText,
  pdfCoverage,
  suggestionFromPdf,
  suggestionToPattern,
} from '../client/patternCapture'

/**
 * Pattern capture (issue #28): one suggestion shape, two extractors. The PDF's
 * text is read through the same parser the envelope photo uses, so a later
 * extractor — a URL, a model — is a third caller of one shape.
 */

const PDF_TEXT = [
  'Grainline Studio',
  'Archer Button-Up',
  'Size 0-18',
  'Views: A B',
].join('\n')

test('a PDF\'s text fills the same form an envelope photo does', () => {
  const suggestion = suggestionFromPdf(PDF_TEXT)
  assert.equal(suggestion.brand, 'Grainline Studio')
  assert.equal(suggestion.name, 'Archer Button-Up')
  assert.equal(suggestion.sizeMin, '0')
  assert.equal(suggestion.sizeMax, '18')
  assert.deepEqual(suggestion.views, ['A', 'B'])
  // The format is known — it is a PDF — not guessed from the words in it.
  assert.equal(suggestion.format, 'pdf')
})

test('pages are joined, and a blank page does not add a gap', () => {
  assert.equal(pagesToText(['one', '  ', 'two']), 'one\n\ntwo')
  assert.equal(pagesToText([]), '')
})

test('the first page with real text wins over a cover that only has a name', () => {
  const pages = ['Grainline', 'Archer Button-Up\nSize 0-18', 'yardage and instructions']
  const chosen = firstTenableText(pages)
  assert.match(chosen, /Archer Button-Up/)
  assert.equal(chosen.includes('yardage'), false)
})

test('a PDF with no tenable page still yields whatever it had', () => {
  assert.equal(firstTenableText(['Grainline', 'Studio']), 'Grainline\n\nStudio')
  assert.equal(firstTenableText([]), '')
})

test('coverage counts the fields found, and says so honestly', () => {
  // Four of the five counted fields are in the sample text; there is no pattern
  // *number* in it, so the coverage is 80% and not a flattering 100.
  assert.equal(pdfCoverage(suggestionFromPdf(PDF_TEXT)), 80)

  const numbered = suggestionFromPdf(`${PDF_TEXT}\nNo. 1001`)
  assert.equal(pdfCoverage(numbered), 100)

  const thin = suggestionFromPdf('nothing useful here')
  assert.ok(pdfCoverage(thin) < 50, `thin coverage was ${pdfCoverage(thin)}`)
})

test('the suggestion becomes a pattern the API accepts', () => {
  const payload = suggestionToPattern(suggestionFromPdf(PDF_TEXT))
  assert.equal(payload.name, 'Archer Button-Up')
  assert.equal(payload.brand, 'Grainline Studio')
  assert.equal(payload.format, 'pdf')
  assert.deepEqual(payload.tags, [])
  // Every field the pattern form has, and nothing it does not.
  for (const key of ['name', 'brand', 'number', 'format', 'category', 'sizeMin', 'sizeMax', 'difficulty', 'year', 'triedAndTrue', 'linkUrl', 'notes', 'tags']) {
    assert.ok(key in payload, `${key} is missing`)
  }
})

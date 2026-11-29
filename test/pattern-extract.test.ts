import test from 'node:test'
import assert from 'node:assert/strict'
import { extractFromHtml, findSizeRange, findYear, jsonLdBlocks, metaTags } from '../server/patternExtract'

/**
 * The page extractor (v2-plan §19). Pure, and tested against **saved fixtures**
 * — the suite makes no network calls, and never will for this.
 */

const FIXTURE = `<!doctype html>
<html>
  <head>
    <title>Archer Button-Up — Grainline Studio</title>
    <meta property="og:title" content="Archer Button-Up" />
    <meta property="og:brand" content="Grainline Studio" />
    <meta name="product:category" content="tops" />
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Product",
        "name": "Archer Button-Up",
        "brand": { "@type": "Brand", "name": "Grainline Studio" },
        "sku": "1001",
        "description": "A modern button-up shirt. Sizes 0-18. Designed in 2020.",
        "category": "shirt"
      }
    </script>
  </head>
  <body><h1>Archer Button-Up</h1></body>
</html>`

test('structured data fills the form', () => {
  const suggestion = extractFromHtml(FIXTURE, 'https://grainline.com/patterns/archer-button-up')
  assert.equal(suggestion.name, 'Archer Button-Up')
  assert.equal(suggestion.brand, 'Grainline Studio')
  assert.equal(suggestion.number, '1001')
  assert.equal(suggestion.year, 2020)
  assert.equal(suggestion.category, 'shirt')
  assert.equal(suggestion.sizeMin, '0')
  assert.equal(suggestion.sizeMax, '18')
  assert.equal(suggestion.linkUrl, 'https://grainline.com/patterns/archer-button-up')
})

test('a page with only meta tags still fills what it can', () => {
  const html = `<html><head>
    <title>Fallen French</title>
    <meta property="og:title" content="Fallen French" />
    <meta property="og:brand" content="Seamwork" />
    <meta name="description" content="A relaxed dress, sizes 8-16" />
  </head></html>`
  const suggestion = extractFromHtml(html, 'https://seamwork.com/fallen-french')
  assert.equal(suggestion.name, 'Fallen French')
  assert.equal(suggestion.brand, 'Seamwork')
  assert.equal(suggestion.sizeMin, '8')
  assert.equal(suggestion.sizeMax, '16')
  // Nothing said a number or a year, so neither is invented.
  assert.equal(suggestion.number, null)
  assert.equal(suggestion.year, null)
})

test('a page with nothing useful yields an empty suggestion, not a wrong one', () => {
  const suggestion = extractFromHtml('<html><body>nothing here</body></html>', 'https://example.com/x')
  assert.equal(suggestion.name, null)
  assert.equal(suggestion.brand, null)
  assert.equal(suggestion.number, null)
  assert.equal(suggestion.year, null)
  assert.equal(suggestion.linkUrl, 'https://example.com/x')
})

test('a malformed JSON-LD block is skipped, and the meta pass still works', () => {
  const html = `<html><head>
    <script type="application/ld+json">{ this is not json }</script>
    <meta property="og:title" content="Still Readable" />
  </head></html>`
  const suggestion = extractFromHtml(html, 'https://example.com/x')
  assert.equal(suggestion.name, 'Still Readable')
  assert.deepEqual(jsonLdBlocks(html), [])
})

test('a @graph of products is read', () => {
  const html = `<html><head><script type="application/ld+json">
    { "@graph": [ { "@type": "WebPage" }, { "@type": "Product", "name": "In Graph", "sku": "77" } ] }
  </script></head></html>`
  const suggestion = extractFromHtml(html, 'https://example.com/x')
  assert.equal(suggestion.name, 'In Graph')
  assert.equal(suggestion.number, '77')
})

test('the meta and JSON-LD scanners find what they should', () => {
  const tags = metaTags(FIXTURE)
  assert.ok(tags.some((tag) => tag.name === 'og:title' && tag.content === 'Archer Button-Up'))
  assert.ok(tags.some((tag) => tag.name === 'product:category'))
  const blocks = jsonLdBlocks(FIXTURE)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0]!['name'], 'Archer Button-Up')
})

test('a size range and a year are read from a line of text', () => {
  assert.deepEqual(findSizeRange('Available in sizes 4-12'), { min: '4', max: '12' })
  assert.deepEqual(findSizeRange('Sizes XXS to XXL'), { min: 'XXS', max: 'XXL' })
  assert.deepEqual(findSizeRange('no sizes here'), { min: null, max: null })
  assert.equal(findYear('Released in 2021'), 2021)
  assert.equal(findYear('size 2019'), null, 'a size is not a year')
})

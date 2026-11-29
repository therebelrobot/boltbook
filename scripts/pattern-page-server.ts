/**
 * A tiny static server for the screenshot run: serves one page that looks like
 * a pattern's page, and one PDF. Bound to the loopback on purpose — the URL
 * import refuses private addresses, so the demo needs the guard relaxed.
 */
import { createServer } from 'node:http'
import { patternCoverPdfBlob } from './pattern-pdf'

/**
 * A one-page pattern page, as a shop would serve it: JSON-LD first, then the
 * meta tags a page usually carries.
 */
export const PATTERN_PAGE = `<!doctype html>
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
  <body><h1>Archer Button-Up</h1><p>A modern button-up shirt.</p></body>
</html>`

const server = createServer((request, response) => {
  if (request.url?.startsWith('/pattern.pdf')) {
    const pdf = patternCoverPdfBlob('Archer Button-Up', 'Grainline Studio', '1001')
    void pdf.arrayBuffer().then((buffer) => {
      response.writeHead(200, { 'content-type': 'application/pdf' })
      response.end(Buffer.from(buffer))
    })
    return
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(PATTERN_PAGE)
})

server.listen(8099, '127.0.0.1', () => {
  console.log('pattern page on http://127.0.0.1:8099/pattern')
})

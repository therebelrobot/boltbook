/**
 * The two artefacts the demo and the tests share: a pattern page as a shop
 * would serve it, and a one-page PDF of the same pattern.
 */
import { patternCoverPdfBlob } from './pattern-pdf'

export { patternCoverPdfBlob }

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


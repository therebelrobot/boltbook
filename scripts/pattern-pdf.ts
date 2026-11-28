/**
 * A one-page PDF with real text, for the demo and for the screenshot run.
 * Written by hand so the repo carries no binary fixture: a PDF is a small text
 * file with an xref table, and this one says what a pattern cover says.
 */
export function patternCoverPdf(title: string, brand: string, number: string): Uint8Array {
  const lines = [
    brand.toUpperCase(),
    title,
    `Size 0-18`,
    `No. ${number}`,
    'Views: A B',
  ]
  const text = lines.map((line, index) => `BT /F1 18 Tf 72 ${740 - index * 28} Td (${escapePdf(line)}) Tj ET`).join('\n')

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ]

  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })

  const xrefOffset = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`

  return new TextEncoder().encode(pdf)
}

/** The same PDF as a Blob, ready to upload. */
export function patternCoverPdfBlob(title: string, brand: string, number: string): Blob {
  return new Blob([patternCoverPdf(title, brand, number) as BlobPart], { type: 'application/pdf' })
}

const escapePdf = (value: string): string => value.replace(/([\\()])/g, '\\$1')

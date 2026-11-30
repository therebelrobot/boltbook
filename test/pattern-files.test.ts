import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from '../server/database'
import { freshApp, json, readJson, type Client } from './helpers'

interface PatternFile {
  id: string
  patternId: string
  filename: string
  contentType: string
  pageCount: number | null
  byteSize: number
  thumbnail: { contentType: string; widthPx: number | null; heightPx: number | null } | null
}

interface Pattern {
  id: string
  name: string
  files: PatternFile[]
}

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n')
const THUMBNAIL_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

const makePattern = async (app: Client, body: Record<string, unknown> = {}): Promise<Pattern> =>
  readJson<Pattern>(await app.request('/api/patterns', json({ name: 'Archer', ...body })))

const uploadFile = (app: Client, patternId: string, bytes: Buffer = PDF_BYTES, query = '?pageCount=12') =>
  app.request(`/api/patterns/${patternId}/file${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: new Uint8Array(bytes),
  })

const uploadThumbnail = (app: Client, patternId: string, fileId: string, bytes = THUMBNAIL_BYTES, query = '?widthPx=360&heightPx=480') =>
  app.request(`/api/patterns/${patternId}/file/${fileId}/thumbnail${query}`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: new Uint8Array(bytes),
  })

test('upload a pattern PDF and read it back', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)

  const created = await uploadFile(app, pattern.id, PDF_BYTES, '?pageCount=12&filename=Archer%20A0.pdf')
  assert.equal(created.status, 201)
  const file = await readJson<PatternFile>(created)
  assert.equal(file.patternId, pattern.id)
  assert.equal(file.filename, 'Archer A0.pdf')
  assert.equal(file.contentType, 'application/pdf')
  assert.equal(file.pageCount, 12)
  assert.equal(file.byteSize, PDF_BYTES.byteLength)
  assert.equal(file.thumbnail, null)

  const reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.equal(reloaded.files.length, 1)
  assert.equal(reloaded.files[0]?.id, file.id)
  assert.equal(reloaded.files[0]?.pageCount, 12)
  // The list carries metadata, never the bytes.
  assert.equal(JSON.stringify(reloaded).includes('%PDF'), false)
})

test('a pattern can hold several PDFs, and adding one leaves the others alone', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)

  const first = await readJson<PatternFile>(await uploadFile(app, pattern.id, PDF_BYTES, '?pageCount=12&filename=body.pdf'))
  const secondBytes = Buffer.from('%PDF-1.7\n% the lining\n%%EOF\n')
  const second = await readJson<PatternFile>(
    await uploadFile(app, pattern.id, secondBytes, '?pageCount=4&filename=lining.pdf'),
  )

  assert.notEqual(second.id, first.id)
  const reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.files.map((file) => file.filename),
    ['body.pdf', 'lining.pdf'],
  )

  // Both still come back byte-for-byte.
  assert.deepEqual(
    Buffer.from(await (await app.request(`/api/patterns/${pattern.id}/file/${first.id}`)).arrayBuffer()),
    PDF_BYTES,
  )
  assert.deepEqual(
    Buffer.from(await (await app.request(`/api/patterns/${pattern.id}/file/${second.id}`)).arrayBuffer()),
    secondBytes,
  )
})

test('the PDF comes back byte-for-byte, inline, with an immutable private cache', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const file = await readJson<PatternFile>(await uploadFile(app, pattern.id))

  const response = await app.request(`/api/patterns/${pattern.id}/file/${file.id}`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.match(response.headers.get('content-disposition') ?? '', /^inline; filename="pattern\.pdf"/)
  assert.match(response.headers.get('cache-control') ?? '', /private/)
  assert.match(response.headers.get('cache-control') ?? '', /immutable/)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PDF_BYTES)
})

test('a thumbnail is stored and served by file id', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const file = await readJson<PatternFile>(await uploadFile(app, pattern.id))

  const response = await uploadThumbnail(app, pattern.id, file.id)
  assert.equal(response.status, 201)
  const withThumbnail = await readJson<PatternFile>(response)
  assert.deepEqual(withThumbnail.thumbnail, { contentType: 'image/png', widthPx: 360, heightPx: 480 })

  const thumbnail = await app.request(`/api/patterns/${pattern.id}/file/${file.id}/thumbnail`)
  assert.equal(thumbnail.status, 200)
  assert.equal(thumbnail.headers.get('content-type'), 'image/png')
  assert.match(thumbnail.headers.get('cache-control') ?? '', /immutable/)
  assert.deepEqual(Buffer.from(await thumbnail.arrayBuffer()), THUMBNAIL_BYTES)
})

test('removing one file leaves the other, and its URL stops serving', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const first = await readJson<PatternFile>(await uploadFile(app, pattern.id, PDF_BYTES, '?filename=one.pdf'))
  const second = await readJson<PatternFile>(await uploadFile(app, pattern.id, PDF_BYTES, '?filename=two.pdf'))

  assert.equal((await app.request(`/api/patterns/${pattern.id}/file/${first.id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await app.request(`/api/patterns/${pattern.id}/file/${first.id}`)).status, 404)

  const reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.files.map((file) => file.id),
    [second.id],
  )
  assert.equal((await app.request(`/api/patterns/${pattern.id}/file/${second.id}`)).status, 200)
})

test('the filename is a label, not a path', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const file = await readJson<PatternFile>(
    await uploadFile(app, pattern.id, PDF_BYTES, `?filename=${encodeURIComponent('../../etc/secrets.pdf')}`),
  )
  assert.equal(file.filename, 'secrets.pdf')

  const response = await app.request(`/api/patterns/${pattern.id}/file/${file.id}`)
  assert.match(response.headers.get('content-disposition') ?? '', /filename="secrets\.pdf"/)
})

test('only a PDF is accepted, and only a JPEG or PNG thumbnail', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)

  const wrongType = await app.request(`/api/patterns/${pattern.id}/file`, {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(PDF_BYTES),
  })
  assert.equal(wrongType.status, 400)

  const file = await readJson<PatternFile>(await uploadFile(app, pattern.id))
  const wrongThumbnail = await app.request(`/api/patterns/${pattern.id}/file/${file.id}/thumbnail`, {
    method: 'POST',
    headers: { 'content-type': 'image/gif' },
    body: new Uint8Array(THUMBNAIL_BYTES),
  })
  assert.equal(wrongThumbnail.status, 400)
})

test('an empty PDF is refused', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  assert.equal((await uploadFile(app, pattern.id, Buffer.alloc(0))).status, 400)
})

test('a bad page count is refused', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  assert.equal((await uploadFile(app, pattern.id, PDF_BYTES, '?pageCount=lots')).status, 400)
})

test('uploading to a missing pattern is a 404', async () => {
  const app = await freshApp()
  assert.equal((await uploadFile(app, 'ghost')).status, 404)
})

test('a file is not served under another pattern', async () => {
  const app = await freshApp()
  const one = await makePattern(app, { name: 'One' })
  const two = await makePattern(app, { name: 'Two' })
  const file = await readJson<PatternFile>(await uploadFile(app, one.id))
  assert.equal((await app.request(`/api/patterns/${two.id}/file/${file.id}`)).status, 404)
})

test('deleting the pattern cascades to every file', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const first = await readJson<PatternFile>(await uploadFile(app, pattern.id))
  const second = await readJson<PatternFile>(await uploadFile(app, pattern.id))

  assert.equal((await app.request(`/api/patterns/${pattern.id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await app.request(`/api/patterns/${pattern.id}/file/${first.id}`)).status, 404)
  assert.equal((await app.request(`/api/patterns/${pattern.id}/file/${second.id}`)).status, 404)
})

test('the migration keeps a pattern’s existing PDF and lets it hold another', () => {
  const database = new DatabaseSync(':memory:')
  // The schema as it was before pattern files became a list, with one PDF in it.
  for (let index = 0; index < 16; index += 1) database.exec(MIGRATIONS[index]!)
  database
    .prepare("INSERT INTO pattern (id, name, created_at, updated_at) VALUES ('p1', 'Archer', '2026-01-01', '2026-01-01')")
    .run()
  database
    .prepare(
      `INSERT INTO pattern_file (id, pattern_id, filename, content_type, page_count, pdf_bytes, created_at, updated_at)
       VALUES ('f1', 'p1', 'Archer.pdf', 'application/pdf', 4, ?, '2026-01-01', '2026-01-01')`,
    )
    .run(new Uint8Array(PDF_BYTES))

  for (let index = 16; index < MIGRATIONS.length; index += 1) database.exec(MIGRATIONS[index]!)

  const kept = database.prepare('SELECT filename, page_count FROM pattern_file WHERE id = ?').get('f1') as
    | { filename: string; page_count: number }
    | undefined
  assert.equal(kept?.filename, 'Archer.pdf')
  assert.equal(kept?.page_count, 4)

  // The constraint is gone: a second file on the same pattern is now allowed.
  database
    .prepare(
      `INSERT INTO pattern_file (id, pattern_id, filename, content_type, page_count, pdf_bytes, created_at, updated_at)
       VALUES ('f2', 'p1', 'Lining.pdf', 'application/pdf', 1, ?, '2026-01-02', '2026-01-02')`,
    )
    .run(new Uint8Array(PDF_BYTES))
  const count = database.prepare('SELECT COUNT(*) AS count FROM pattern_file WHERE pattern_id = ?').get('p1') as {
    count: number
  }
  assert.equal(count.count, 2)
})

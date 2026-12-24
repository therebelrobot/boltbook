import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from '../server/database'
import { fabricWithCut, freshApp, json, put, readJson } from './helpers'

/**
 * Colour swatches (v2-plan §18): a strip of hex keys on a fabric, a photo role
 * for a picture *of a colour*, and a filter that matches by near colour in
 * OKLab rather than by string.
 */

interface Swatch {
  id: string
  hex: string
  name: string | null
  position: number
  sourcePhotoId: string | null
}

const PIXELS = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

const upload = (app: Awaited<ReturnType<typeof freshApp>>, fabricId: string, query = '') =>
  app.request(`/api/fabrics/${fabricId}/photos${query}`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: new Uint8Array(PIXELS),
  })

test('a fabric holds a strip of colour keys', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Washed linen' })

  const first = await readJson<Swatch>(await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#4E7A4A', name: 'green' })))
  assert.equal(first.hex, '#4e7a4a', 'hex is normalised to lower case')
  assert.equal(first.name, 'green')
  assert.equal(first.position, 0)

  const second = await readJson<Swatch>(await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#232b45' })))
  assert.equal(second.position, 1)
  assert.equal(second.name, null)

  const reloaded = await readJson<{ swatches: Swatch[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(reloaded.swatches.map((swatch) => swatch.hex), ['#4e7a4a', '#232b45'])
})

test('a swatch colour must be #rrggbb', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  for (const bad of ['green', '#abc', '4e7a4a', '#4e7a4g', '#4e7a4a00']) {
    const response = await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: bad }))
    assert.equal(response.status, 400, `${bad} should be refused`)
  }
})

test('a fabric holds at most eight keys', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  for (let index = 0; index < 8; index += 1) {
    const response = await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: `#${(index * 17).toString(16).padStart(2, '0')}2288` }))
    assert.equal(response.status, 201)
  }
  assert.equal((await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#ffffff' }))).status, 409)
})

test('a swatch can be renamed and re-coloured, and removed', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  const swatch = await readJson<Swatch>(await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#4e7a4a', name: 'green' })))

  const renamed = await readJson<Swatch>(
    await app.request(`/api/fabrics/${fabric.id}/swatches/${swatch.id}`, put({ name: 'moss' })),
  )
  assert.equal(renamed.name, 'moss')
  assert.equal(renamed.hex, '#4e7a4a', 'a name-only edit keeps the colour')

  const recoloured = await readJson<Swatch>(
    await app.request(`/api/fabrics/${fabric.id}/swatches/${swatch.id}`, put({ hex: '#9caf88' })),
  )
  assert.equal(recoloured.hex, '#9caf88')

  assert.equal((await app.request(`/api/fabrics/${fabric.id}/swatches/${swatch.id}`, { method: 'DELETE' })).status, 200)
  const reloaded = await readJson<{ swatches: Swatch[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(reloaded.swatches, [])
})

test('the colour filter matches near colours, not strings', async () => {
  const app = await freshApp()
  const green = await fabricWithCut(app, { name: 'Linen', colour: 'sage green' })
  const red = await fabricWithCut(app, { name: 'Wool', colour: 'rust' })
  await app.request(`/api/fabrics/${green.id}/swatches`, json({ hex: '#4e7a4a' }))
  await app.request(`/api/fabrics/${red.id}/swatches`, json({ hex: '#b23a34' }))

  // A neighbouring green — not the stored hex, and not the word "green".
  const near = await readJson<Array<{ name: string }>>(await app.request('/api/fabrics?colour=%23527d4c'))
  assert.deepEqual(near.map((fabric) => fabric.name), ['Linen'])

  // A rust query finds the wool, not the linen.
  const rust = await readJson<Array<{ name: string }>>(await app.request('/api/fabrics?colour=%23b0392f'))
  assert.deepEqual(rust.map((fabric) => fabric.name), ['Wool'])

  // Far from everything: nothing.
  const blue = await readJson<Array<{ name: string }>>(await app.request('/api/fabrics?colour=%233a5e9a'))
  assert.deepEqual(blue, [])

  // And it is still a hex value, so a word is a 400 rather than an empty list.
  assert.equal((await app.request('/api/fabrics?colour=green')).status, 400)
})

test('a photo can be marked as a swatch, and says so', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  const photo = await readJson<{ id: string; role: string }>(await upload(app, fabric.id))
  assert.equal(photo.role, 'photo')

  const marked = await readJson<{ role: string }>(
    await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'swatch' }),
    }),
  )
  assert.equal(marked.role, 'swatch')

  // Uploaded as a swatch directly, when the camera flow knows what it is.
  const direct = await readJson<{ role: string }>(await upload(app, fabric.id, '?role=swatch'))
  assert.equal(direct.role, 'swatch')
  assert.equal((await upload(app, fabric.id, '?role=nonsense')).status, 400)

  const reloaded = await readJson<{ photos: Array<{ role: string }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(reloaded.photos.map((entry) => entry.role), ['swatch', 'swatch'])
})

test('a swatch remembers the photo it was read from', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  const photo = await readJson<{ id: string }>(await upload(app, fabric.id, '?role=swatch'))
  const swatch = await readJson<Swatch>(
    await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#4e7a4a', sourcePhotoId: photo.id })),
  )
  assert.equal(swatch.sourcePhotoId, photo.id)

  // Deleting the photo leaves the colour: the key is the record, the photo the
  // evidence for it.
  await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`, { method: 'DELETE' })
  const reloaded = await readJson<{ swatches: Swatch[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(reloaded.swatches[0]!.hex, '#4e7a4a')
  assert.equal(reloaded.swatches[0]!.sourcePhotoId, null)
})

test('a swatch source photo must exist on the same fabric', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  const other = await fabricWithCut(app, { name: 'Cotton' })
  const foreignPhoto = await readJson<{ id: string }>(await upload(app, other.id, '?role=swatch'))

  for (const sourcePhotoId of ['missing-photo', foreignPhoto.id]) {
    const response = await app.request(
      `/api/fabrics/${fabric.id}/swatches`,
      json({ hex: '#4e7a4a', sourcePhotoId }),
    )
    assert.equal(response.status, 400, `${sourcePhotoId} should be refused`)
    assert.equal((await readJson<{ error: string }>(response)).error, 'invalid_request')
  }
  const reloaded = await readJson<{ swatches: Swatch[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(reloaded.swatches.length, 0)
})

test('deleting the fabric takes its swatches with it', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#4e7a4a' }))
  assert.equal((await app.request(`/api/fabrics/${fabric.id}`, { method: 'DELETE' })).status, 200)
  const remaining = await readJson<Array<{ swatches: Swatch[] }>>(await app.request('/api/fabrics'))
  assert.deepEqual(remaining, [])
})

test('swatches travel in the export and come back', async () => {
  const source = await freshApp()
  const fabric = await fabricWithCut(source, { name: 'Linen' })
  await source.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#4e7a4a', name: 'green' }))
  const zip = Buffer.from(await (await source.request('/api/export')).arrayBuffer())

  const target = await freshApp()
  const response = await target.request('/api/import?mode=replace', {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(zip),
  })
  assert.equal(response.status, 200)

  const reloaded = await readJson<Array<{ swatches: Swatch[] }>>(await target.request('/api/fabrics'))
  assert.deepEqual(
    reloaded[0]!.swatches.map((swatch) => [swatch.hex, swatch.name]),
    [['#4e7a4a', 'green']],
  )
})

test('the swatch migration defaults existing photos to ordinary', () => {
  const database = new DatabaseSync(':memory:')
  for (let index = 0; index < 14; index += 1) database.exec(MIGRATIONS[index]!)
  database
    .prepare("INSERT INTO notion (id, name, created_at, updated_at) VALUES ('n1', 'Zip', '2026-01-01', '2026-01-01')")
    .run()
  database
    .prepare(
      `INSERT INTO photo (id, entity_type, entity_id, position, content_type, bytes, created_at)
       VALUES ('p1', 'notion', 'n1', 0, 'image/png', ?, '2026-01-01')`,
    )
    .run(new Uint8Array([1, 2, 3]))

  for (let index = 14; index < MIGRATIONS.length; index += 1) database.exec(MIGRATIONS[index]!)

  const photo = database.prepare("SELECT role FROM photo WHERE id = 'p1'").get() as { role: string }
  assert.equal(photo.role, 'photo')
  const swatches = database.prepare('SELECT COUNT(*) AS n FROM fabric_swatch').get() as { n: number }
  assert.equal(swatches.n, 0)
})

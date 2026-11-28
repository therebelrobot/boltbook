import test from 'node:test'
import assert from 'node:assert/strict'
import { fabricWithCut, freshApp, json, readJson } from './helpers'

/**
 * White balance as stored parameters (v2-plan §21): three channel gains on the
 * photo row. The bytes are evidence and never rewritten, so reset must be
 * byte-identical, and the numbers must survive an export.
 */

const PIXELS = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7])

const upload = (app: Awaited<ReturnType<typeof freshApp>>, fabricId: string) =>
  app.request(`/api/fabrics/${fabricId}/photos`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: new Uint8Array(PIXELS),
  })

const patch = (body: unknown): RequestInit => ({
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

interface PhotoShape {
  id: string
  whiteBalance: { red: number; green: number; blue: number }
}

test('a photo starts neutral, and a correction is stored, not baked in', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  const photo = await readJson<PhotoShape>(await upload(app, fabric.id))
  assert.deepEqual(photo.whiteBalance, { red: 1, green: 1, blue: 1 })

  const corrected = await readJson<PhotoShape>(
    await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`, patch({ whiteBalance: { red: 0.85, green: 1, blue: 1.2 } })),
  )
  assert.deepEqual(corrected.whiteBalance, { red: 0.85, green: 1, blue: 1.2 })

  // The bytes are untouched: fetching the photo returns exactly what went up.
  const bytes = await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`)
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), PIXELS)

  // Reset returns it to the original rendering, and the bytes are still the same.
  const reset = await readJson<PhotoShape>(
    await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`, patch({ whiteBalance: { red: 1, green: 1, blue: 1 } })),
  )
  assert.deepEqual(reset.whiteBalance, { red: 1, green: 1, blue: 1 })
  const bytesAfter = await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`)
  assert.deepEqual(Buffer.from(await bytesAfter.arrayBuffer()), PIXELS)
})

test('a gain outside the sane range is refused', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  const photo = await readJson<PhotoShape>(await upload(app, fabric.id))
  for (const gains of [
    { red: 0, green: 1, blue: 1 },
    { red: 10, green: 1, blue: 1 },
    { red: 'lots', green: 1, blue: 1 },
  ]) {
    const response = await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`, patch({ whiteBalance: gains }))
    assert.equal(response.status, 400, JSON.stringify(gains))
  }
})

test('one patch can set the role and the correction together', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' })
  const photo = await readJson<PhotoShape & { role: string }>(await upload(app, fabric.id))
  const both = await readJson<PhotoShape & { role: string }>(
    await app.request(
      `/api/photos/fabric/${fabric.id}/${photo.id}`,
      patch({ role: 'swatch', whiteBalance: { red: 1.1, green: 1, blue: 0.9 } }),
    ),
  )
  assert.equal(both.role, 'swatch')
  assert.deepEqual(both.whiteBalance, { red: 1.1, green: 1, blue: 0.9 })
})

test('the correction travels in the export and comes back', async () => {
  const source = await freshApp()
  const fabric = await fabricWithCut(source, { name: 'Linen' })
  const photo = await readJson<PhotoShape>(await upload(source, fabric.id))
  await source.request(
    `/api/photos/fabric/${fabric.id}/${photo.id}`,
    patch({ role: 'swatch', whiteBalance: { red: 0.8, green: 1, blue: 1.25 } }),
  )

  const zip = Buffer.from(await (await source.request('/api/export')).arrayBuffer())
  const target = await freshApp()
  const response = await target.request('/api/import?mode=replace', {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(zip),
  })
  assert.equal(response.status, 200)

  const reloaded = await readJson<Array<{ photos: Array<PhotoShape & { role: string }> }>>(await target.request('/api/fabrics'))
  assert.deepEqual(reloaded[0]!.photos[0]!.whiteBalance, { red: 0.8, green: 1, blue: 1.25 })
  // The photo's role travels too — the export's column list is explicit, and it
  // had dropped both of these until this test compared an export to its input.
  assert.equal(reloaded[0]!.photos[0]!.role, 'swatch')
  // And the bytes came back byte-for-byte, as the original.
  const bytes = await target.request(`/api/photos/fabric/${fabric.id}/${photo.id}`)
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), PIXELS)
})

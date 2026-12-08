import test from 'node:test'
import assert from 'node:assert/strict'
import { freshApp, json, put, readJson, type Client } from './helpers'

interface View {
  id: string
  label: string
  position: number
  requirements: Array<{ id: string; role: string; lengthMm: number | null }>
}
interface Pattern {
  id: string
  name: string
  brand: string | null
  triedAndTrue: boolean
  format: string | null
  views: View[]
}

const makePattern = async (app: Client, body: Record<string, unknown> = {}) =>
  readJson<Pattern>(await app.request('/api/patterns', json({ name: 'Shirt', ...body })))

test('create a pattern and read it back with no views', async () => {
  const app = await freshApp()
  const created = await app.request(
    '/api/patterns',
    json({ name: 'Archer Button-Up', brand: 'Grainline', category: 'tops', format: 'pdf', triedAndTrue: true }),
  )
  assert.equal(created.status, 201)
  const pattern = await readJson<Pattern>(created)
  assert.equal(pattern.name, 'Archer Button-Up')
  assert.equal(pattern.brand, 'Grainline')
  assert.equal(pattern.triedAndTrue, true)
  assert.deepEqual(pattern.views, [])
})

test('a pattern needs a name', async () => {
  const app = await freshApp()
  assert.equal((await app.request('/api/patterns', json({ name: '' }))).status, 400)
})

test('a pattern link must be http(s) at write time, not filtered at the click', async () => {
  const app = await freshApp()

  const rejected = await app.request('/api/patterns', json({ name: 'Sneaky', linkUrl: 'javascript:alert(1)' }))
  assert.equal(rejected.status, 400)
  assert.equal((await readJson<unknown[]>(await app.request('/api/patterns'))).length, 0)

  const stillRejected = await app.request('/api/patterns', json({ name: 'Sneaky', linkUrl: 'JAVASCRIPT:alert(1)' }))
  assert.equal(stillRejected.status, 400)

  const dataUrlRejected = await app.request('/api/patterns', json({ name: 'Sneaky', linkUrl: 'data:text/html,hi' }))
  assert.equal(dataUrlRejected.status, 400)

  const created = await readJson<{ id: string; linkUrl: string | null }>(
    await app.request('/api/patterns', json({ name: 'Archer', linkUrl: 'https://example.com/archer' })),
  )
  assert.equal(created.linkUrl, 'https://example.com/archer')

  const updateRejected = await app.request(`/api/patterns/${created.id}`, put({ name: 'Archer', linkUrl: 'javascript:alert(1)' }))
  assert.equal(updateRejected.status, 400)
  const unchanged = await readJson<{ linkUrl: string | null }>(await app.request(`/api/patterns/${created.id}`))
  assert.equal(unchanged.linkUrl, 'https://example.com/archer')

  const cleared = await app.request(`/api/patterns/${created.id}`, put({ name: 'Archer', linkUrl: null }))
  assert.equal(cleared.status, 200)
  const afterClear = await readJson<{ linkUrl: string | null }>(await app.request(`/api/patterns/${created.id}`))
  assert.equal(afterClear.linkUrl, null)
})

test('an unknown format is refused', async () => {
  const app = await freshApp()
  assert.equal((await app.request('/api/patterns', json({ name: 'X', format: 'papyrus' }))).status, 400)
})

test('views and requirements attach to a pattern and read back nested', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)

  const view = await readJson<View>(
    await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A', description: 'sleeveless' })),
  )
  assert.equal(view.label, 'A')
  assert.equal(view.position, 0)

  await app.request(
    `/api/patterns/${pattern.id}/views/${view.id}/requirements`,
    json({ role: 'garment', lengthMm: 1800, fabricWidthMm: 1400 }),
  )
  await app.request(`/api/patterns/${pattern.id}/views/${view.id}/requirements`, json({ role: 'interfacing', lengthMm: 500 }))

  const reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.equal(reloaded.views.length, 1)
  assert.equal(reloaded.views[0]!.requirements.length, 2)
  assert.deepEqual(reloaded.views[0]!.requirements.map((r) => r.role).sort(), ['garment', 'interfacing'])
})

test('a second view gets the next position', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A' }))
  const second = await readJson<View>(await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'B' })))
  assert.equal(second.position, 1)
})

test('a requirement needs the role it is given', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const view = await readJson<View>(await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A' })))
  const bad = await app.request(
    `/api/patterns/${pattern.id}/views/${view.id}/requirements`,
    json({ role: 'outer', lengthMm: 1000 }),
  )
  assert.equal(bad.status, 400)
})

test('a view on the wrong pattern is a 404', async () => {
  const app = await freshApp()
  const one = await makePattern(app, { name: 'One' })
  const two = await makePattern(app, { name: 'Two' })
  const view = await readJson<View>(await app.request(`/api/patterns/${one.id}/views`, json({ label: 'A' })))
  const response = await app.request(`/api/patterns/${two.id}/views/${view.id}`, put({ label: 'A' }))
  assert.equal(response.status, 404)
})

test('deleting a view cascades its requirements', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const view = await readJson<View>(await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A' })))
  await app.request(`/api/patterns/${pattern.id}/views/${view.id}/requirements`, json({ role: 'garment', lengthMm: 1800 }))
  assert.equal((await app.request(`/api/patterns/${pattern.id}/views/${view.id}`, { method: 'DELETE' })).status, 200)
  const reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(reloaded.views, [])
})

test('a requirement speaks the same role vocabulary as fabric', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const view = await readJson<View>(await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A' })))

  // Every cloth role the shelf knows, a requirement may ask for.
  for (const role of ['garment', 'lining', 'interfacing', 'interlining', 'canvas', 'backing', 'muslin', 'other']) {
    const created = await app.request(
      `/api/patterns/${pattern.id}/views/${view.id}/requirements`,
      json({ role, lengthMm: 1000 }),
    )
    assert.equal(created.status, 201, `${role} should be accepted`)
  }

  // `main` was the old spelling of `garment`; migration 14 retired it.
  const stale = await app.request(
    `/api/patterns/${pattern.id}/views/${view.id}/requirements`,
    json({ role: 'main', lengthMm: 1000 }),
  )
  assert.equal(stale.status, 400)
})

test('deleting a pattern removes it entirely', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  assert.equal((await app.request(`/api/patterns/${pattern.id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await app.request(`/api/patterns/${pattern.id}`)).status, 404)
})

test('filters narrow by brand, category and tried-and-true', async () => {
  const app = await freshApp()
  await makePattern(app, { name: 'Archer', brand: 'Grainline', category: 'tops', triedAndTrue: true })
  await makePattern(app, { name: 'Ginger', brand: 'Closet Core', category: 'bottoms' })

  const byBrand = await readJson<Pattern[]>(await app.request('/api/patterns?brand=Grainline'))
  assert.deepEqual(byBrand.map((p) => p.name), ['Archer'])

  const byCategory = await readJson<Pattern[]>(await app.request('/api/patterns?category=bottoms'))
  assert.deepEqual(byCategory.map((p) => p.name), ['Ginger'])

  const tnt = await readJson<Pattern[]>(await app.request('/api/patterns?triedAndTrue=true'))
  assert.deepEqual(tnt.map((p) => p.name), ['Archer'])
})

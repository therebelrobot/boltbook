import test from 'node:test'
import assert from 'node:assert/strict'
import { fabricWithCut, freshApp, json, put, readJson } from './helpers'

const IMPOSSIBLE_DATES = ['2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '0000-00-00', '2026-01-00']

test('a cut refuses an impossible wash or acquisition date and keeps the valid one', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Linen' }, { lengthMm: 1000, washedOn: '2024-02-29', acquiredOn: '2024-02-29' })
  const cutPath = `/api/fabrics/${fabric.id}/cuts/${fabric.cutId}`

  for (const date of IMPOSSIBLE_DATES) {
    for (const field of ['washedOn', 'acquiredOn']) {
      const response = await app.request(cutPath, put({ lengthMm: 1000, washedOn: '2024-02-29', acquiredOn: '2024-02-29', [field]: date }))
      assert.equal(response.status, 400, `${field}=${date} should be refused`)
      assert.equal((await readJson<{ error: string }>(response)).error, 'invalid_request')
    }
  }

  const stored = await readJson<{ cuts: Array<{ washedOn: string | null; acquiredOn: string | null }> }>(
    await app.request(`/api/fabrics/${fabric.id}`),
  )
  assert.equal(stored.cuts[0]!.washedOn, '2024-02-29')
  assert.equal(stored.cuts[0]!.acquiredOn, '2024-02-29')

  const valid = await app.request(cutPath, put({ lengthMm: 1000, washedOn: '2024-02-29', acquiredOn: '2024-02-29' }))
  assert.equal(valid.status, 200)
})

test('a project refuses impossible started and finished dates', async () => {
  const app = await freshApp()
  const valid = await app.request('/api/projects', json({ title: 'Shirt', startedOn: '2024-02-29', finishedOn: '2024-02-29' }))
  assert.equal(valid.status, 201)

  for (const date of IMPOSSIBLE_DATES) {
    for (const field of ['startedOn', 'finishedOn']) {
      const response = await app.request('/api/projects', json({ title: 'Shirt', [field]: date }))
      assert.equal(response.status, 400, `${field}=${date} should be refused`)
      assert.equal((await readJson<{ error: string }>(response)).error, 'invalid_request')
    }
  }
})

test('thread and tool refuse an impossible acquisition date', async () => {
  const app = await freshApp()

  assert.equal((await app.request('/api/threads', json({ name: 'Mara 120', acquiredOn: '2024-02-29' }))).status, 201)
  assert.equal((await app.request('/api/tools', json({ name: 'Ruler', acquiredOn: '2024-02-29' }))).status, 201)

  for (const date of IMPOSSIBLE_DATES) {
    const thread = await app.request('/api/threads', json({ name: 'Mara 120', acquiredOn: date }))
    assert.equal(thread.status, 400, `thread acquiredOn=${date} should be refused`)
    assert.equal((await readJson<{ error: string }>(thread)).error, 'invalid_request')

    const tool = await app.request('/api/tools', json({ name: 'Ruler', acquiredOn: date }))
    assert.equal(tool.status, 400, `tool acquiredOn=${date} should be refused`)
    assert.equal((await readJson<{ error: string }>(tool)).error, 'invalid_request')
  }
})

test('a malformed date shape is still refused', async () => {
  const app = await freshApp()
  const response = await app.request('/api/projects', json({ title: 'Shirt', startedOn: '2024-2-9' }))
  assert.equal(response.status, 400)
})

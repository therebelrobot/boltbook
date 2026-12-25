import test from 'node:test'
import assert from 'node:assert/strict'
import { storableRecord, undoStashDelete, type UndoCall } from '../client/stashUndo'

interface RecordedCall {
  path: string
  method: string
  body: unknown
}

function fakeApi(calls: RecordedCall[], fabricCuts: Array<{ id: string }> = [{ id: 'auto-cut' }]): UndoCall {
  const call: UndoCall = async <T,>(path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET'
    calls.push({ path, method, body: options.body })
    if (method === 'POST' && (path === '/api/fabrics' || path === '/api/threads')) return { id: 'new-id' } as T
    if (method === 'GET' && path === '/api/fabrics/new-id') return { cuts: fabricCuts } as T
    return { ok: true } as T
  }
  return call
}

test('undoing a fabric delete fills the auto-created cut and restores wash fields, swatches and tags', async () => {
  const snapshot = {
    id: 'old-fabric-id',
    name: 'Linen',
    role: 'garment',
    fibre: 'linen',
    widthMm: 1400,
    tags: ['linen', 'summer'],
    photos: [{ id: 'photo-1', entityType: 'fabric', entityId: 'old-fabric-id' }],
    cuts: [
      {
        id: 'old-cut-1',
        fabricId: 'old-fabric-id',
        position: 0,
        lengthMm: 2500,
        originalLengthMm: 3000,
        lengthPreWashMm: 3000,
        lengthPostWashMm: 2850,
        washedOn: '2026-12-01',
        costMinor: 2400,
        currency: 'USD',
        acquiredOn: '2026-11-20',
        createdAt: '2026-11-20T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'old-cut-2',
        fabricId: 'old-fabric-id',
        position: 1,
        lengthMm: 1200,
        originalLengthMm: 1500,
        lengthPreWashMm: null,
        lengthPostWashMm: null,
        washedOn: null,
        costMinor: 900,
        currency: 'USD',
        acquiredOn: null,
        createdAt: '2026-11-21T00:00:00.000Z',
        updatedAt: '2026-11-21T00:00:00.000Z',
      },
    ],
    swatches: [
      { id: 'old-swatch-1', fabricId: 'old-fabric-id', hex: '#aabbcc', name: 'Mist', sourcePhotoId: 'old-photo' },
      { id: 'old-swatch-2', fabricId: 'old-fabric-id', hex: '#112233', name: null, sourcePhotoId: null },
    ],
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }
  const calls: RecordedCall[] = []
  await undoStashDelete('fabric', '/api/fabrics', snapshot, fakeApi(calls))

  assert.deepEqual(
    calls.map((entry) => `${entry.method} ${entry.path}`),
    [
      'POST /api/fabrics',
      'GET /api/fabrics/new-id',
      'PUT /api/fabrics/new-id/cuts/auto-cut',
      'POST /api/fabrics/new-id/cuts',
      'POST /api/fabrics/new-id/swatches',
      'POST /api/fabrics/new-id/swatches',
    ],
  )

  const createBody = calls[0]!.body as Record<string, unknown>
  for (const key of ['id', 'photos', 'cuts', 'swatches', 'createdAt', 'updatedAt']) {
    assert.equal(key in createBody, false, `${key} is not sent to the create endpoint`)
  }
  assert.equal(createBody.name, 'Linen')
  assert.deepEqual(createBody.tags, ['linen', 'summer'])

  assert.deepEqual(calls[2]!.body, {
    lengthMm: 2500,
    originalLengthMm: 3000,
    lengthPreWashMm: 3000,
    lengthPostWashMm: 2850,
    washedOn: '2026-12-01',
    costMinor: 2400,
    currency: 'USD',
    acquiredOn: '2026-11-20',
  })
  assert.deepEqual(calls[3]!.body, {
    lengthMm: 1200,
    originalLengthMm: 1500,
    lengthPreWashMm: null,
    lengthPostWashMm: null,
    washedOn: null,
    costMinor: 900,
    currency: 'USD',
    acquiredOn: null,
  })

  assert.deepEqual(calls[4]!.body, { hex: '#aabbcc', name: 'Mist', sourcePhotoId: null })
  assert.deepEqual(calls[5]!.body, { hex: '#112233', name: null, sourcePhotoId: null })
})

test('a single-cut fabric is restored by updating the auto-created cut, not adding a second one', async () => {
  const snapshot = {
    id: 'old-fabric-id',
    name: 'Wool',
    cuts: [
      {
        id: 'old-cut-1',
        lengthMm: 1800,
        originalLengthMm: 2000,
        lengthPreWashMm: 2000,
        lengthPostWashMm: 1800,
        washedOn: '2026-12-02',
        costMinor: null,
        currency: null,
        acquiredOn: null,
      },
    ],
    swatches: [],
  }
  const calls: RecordedCall[] = []
  await undoStashDelete('fabric', '/api/fabrics', snapshot, fakeApi(calls))

  const cutPosts = calls.filter((entry) => entry.method === 'POST' && entry.path.endsWith('/cuts'))
  assert.equal(cutPosts.length, 0, 'no extra cut is added alongside the empty auto-created one')
  const cutPuts = calls.filter((entry) => entry.method === 'PUT' && entry.path === '/api/fabrics/new-id/cuts/auto-cut')
  assert.equal(cutPuts.length, 1)
  assert.equal((cutPuts[0]!.body as Record<string, unknown>).lengthMm, 1800)
})

test('undoing a non-fabric stash delete re-creates only the record', async () => {
  const snapshot = {
    id: 'old-thread-id',
    name: 'Mara 120',
    colour: 'navy',
    lengthM: 250,
    tags: ['navy'],
    photos: [{ id: 'photo-1' }],
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  }
  const calls: RecordedCall[] = []
  await undoStashDelete('thread', '/api/threads', snapshot, fakeApi(calls))

  assert.deepEqual(
    calls.map((entry) => `${entry.method} ${entry.path}`),
    ['POST /api/threads'],
  )
  assert.equal('id' in (calls[0]!.body as Record<string, unknown>), false)
  assert.equal('photos' in (calls[0]!.body as Record<string, unknown>), false)
  assert.equal((calls[0]!.body as Record<string, unknown>).name, 'Mara 120')
})

test('storableRecord leaves the snapshot untouched', () => {
  const snapshot = { id: 'a', name: 'Linen', photos: [], tags: ['linen'] }
  const copy = storableRecord(snapshot)
  assert.deepEqual(copy, { name: 'Linen', tags: ['linen'] })
  assert.deepEqual(snapshot, { id: 'a', name: 'Linen', photos: [], tags: ['linen'] })
})

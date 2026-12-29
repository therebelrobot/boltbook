import test from 'node:test'
import assert from 'node:assert/strict'
import { replacePhoto, uploadPhoto } from '../client/api'
import type { Photo } from '../shared/model'

const previous = {
  id: 'old-photo',
  role: 'swatch' as const,
  whiteBalance: { red: 0.3, green: 0.3, blue: 1.5 },
}

const uploaded: Photo = {
  id: 'new-photo',
  entityType: 'fabric',
  entityId: 'fabric-1',
  position: 0,
  role: 'swatch',
  whiteBalance: { red: 1, green: 1, blue: 1 },
  contentType: 'image/jpeg',
  widthPx: 100,
  heightPx: 80,
  byteSize: 4,
  createdAt: '2026-12-29T00:00:00.000Z',
}

interface RecordedCall {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
}

function stubFetch(
  respond: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { calls: RecordedCall[]; restore: () => void } {
  const original = globalThis.fetch
  const calls: RecordedCall[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]),
    )
    calls.push({ url, method: init?.method ?? 'GET', headers, body: init?.body })
    return respond(url, init)
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('replacing a photo keeps its role and white balance before deleting the old one', async () => {
  const stub = stubFetch((url, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'POST') return jsonResponse(uploaded, 201)
    if (method === 'PATCH') return jsonResponse({ ...uploaded, whiteBalance: previous.whiteBalance })
    if (method === 'DELETE') return jsonResponse({ ok: true })
    throw new Error(`unexpected ${method} ${url}`)
  })
  try {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' })
    const result = await replacePhoto('fabric', 'fabric-1', previous, blob, 100, 80)
    assert.equal(result.id, 'new-photo')

    assert.equal(stub.calls.length, 3)
    const [post, patch, del] = stub.calls
    assert.equal(post!.method, 'POST')
    assert.equal(post!.url, '/api/photos/fabric/fabric-1?widthPx=100&heightPx=80&role=swatch')
    assert.equal(post!.headers['x-boltbook-request'], '1')
    assert.equal(post!.headers['content-type'], 'image/jpeg')

    assert.equal(patch!.method, 'PATCH')
    assert.equal(patch!.url, '/api/photos/fabric/fabric-1/new-photo')
    assert.deepEqual(JSON.parse(String(patch!.body)), { whiteBalance: previous.whiteBalance })

    assert.equal(del!.method, 'DELETE')
    assert.equal(del!.url, '/api/photos/fabric/fabric-1/old-photo')
    assert.equal(del!.headers['x-boltbook-request'], '1')
  } finally {
    stub.restore()
  }
})

test('an ordinary photo replacement sends role=photo too', async () => {
  const stub = stubFetch((url, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'POST') return jsonResponse(uploaded, 201)
    if (method === 'PATCH') return jsonResponse(uploaded)
    if (method === 'DELETE') return jsonResponse({ ok: true })
    throw new Error(`unexpected ${method} ${url}`)
  })
  try {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/jpeg' })
    await replacePhoto('fabric', 'fabric-1', { ...previous, role: 'photo' }, blob, 100, 80)
    assert.match(stub.calls[0]!.url, /[?&]role=photo(&|$)/)
  } finally {
    stub.restore()
  }
})

test('uploadPhoto without a role leaves the role query out', async () => {
  const stub = stubFetch(() => jsonResponse({ ...uploaded, role: 'photo' }, 201))
  try {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/jpeg' })
    await uploadPhoto('fabric', 'fabric-1', blob, 10, 20)
    assert.equal(stub.calls[0]!.url, '/api/photos/fabric/fabric-1?widthPx=10&heightPx=20')
  } finally {
    stub.restore()
  }
})

test('a failed upload leaves the old photo untouched', async () => {
  const stub = stubFetch(() => jsonResponse({ error: 'server_error', message: 'nope' }, 500))
  try {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/jpeg' })
    await assert.rejects(() => replacePhoto('fabric', 'fabric-1', previous, blob, 100, 80))
    assert.equal(stub.calls.length, 1)
    assert.equal(stub.calls[0]!.method, 'POST')
  } finally {
    stub.restore()
  }
})

test('a failed delete is surfaced instead of leaving two photos silently', async () => {
  const stub = stubFetch((url, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'POST') return jsonResponse(uploaded, 201)
    if (method === 'PATCH') return jsonResponse(uploaded)
    if (method === 'DELETE') return jsonResponse({ error: 'server_error', message: 'nope' }, 500)
    throw new Error(`unexpected ${method} ${url}`)
  })
  try {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/jpeg' })
    await assert.rejects(() => replacePhoto('fabric', 'fabric-1', previous, blob, 100, 80))
  } finally {
    stub.restore()
  }
})

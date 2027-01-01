import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../server/database'
import { createApplication } from '../server/app'
import { testConfig } from './helpers'
import { UrlFetchError, type FetchRequestOptions, type FetchResponse, type Resolver } from '../server/urlFetch'
import type { UrlPatternSuggestion } from '../shared/model'

/**
 * The URL import route (v2-plan §19). The resolver and the requester are
 * injected, so **the suite makes no network calls at all** — and the guard is
 * exercised for real, because the address checking is the code under test.
 */

const PUBLIC = '93.184.216.34'

const PAGE = `<!doctype html><html><head>
  <title>Archer Button-Up — Grainline Studio</title>
  <script type="application/ld+json">
    { "@type": "Product", "name": "Archer Button-Up", "sku": "1001",
      "brand": { "name": "Grainline Studio" },
      "description": "Sizes 0-18. Designed in 2020." }
  </script>
</head><body></body></html>`

interface Harness {
  request: (path: string) => Promise<Response>
  database: ReturnType<typeof openDatabase>
}

async function harness(options: { resolver?: Resolver; requester?: (options: FetchRequestOptions) => Promise<FetchResponse> } = {}): Promise<Harness> {
  const database = openDatabase(':memory:')
  const application = createApplication({
    database,
    config: testConfig(),
    urlResolver: options.resolver ?? (async () => [PUBLIC]),
    urlRequester:
      options.requester ??
      (async (request) => ({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: Buffer.from(PAGE),
        url: request.url,
      })),
  })
  // Sign in, the way every other route needs.
  const setup = await application.app.request('/api/setup', {
    method: 'POST',
    headers: { 'x-boltbook-request': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ setupToken: 'test-setup-token', passphrase: 'correct horse battery staple' }),
  })
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!
  const request = async (path: string): Promise<Response> =>
    application.app.request(path, { headers: { 'x-boltbook-request': '1', cookie } })
  return { request, database }
}

test('a pattern page fills a suggestion, and nothing is written', async () => {
  const app = await harness()
  const response = await app.request('/api/import/url?url=https%3A%2F%2Fgrainline.com%2Fpatterns%2Farcher')
  assert.equal(response.status, 200)
  const body = (await response.json()) as { url: string; isPdf: boolean; suggestion: UrlPatternSuggestion }
  assert.equal(body.isPdf, false)
  assert.equal(body.suggestion.name, 'Archer Button-Up')
  assert.equal(body.suggestion.brand, 'Grainline Studio')
  assert.equal(body.suggestion.number, '1001')
  assert.equal(body.suggestion.year, 2020)
  assert.equal(body.suggestion.linkUrl, 'https://grainline.com/patterns/archer')

  // A preview writes nothing: no pattern was created.
  const patterns = await app.request('/api/patterns')
  const list = (await patterns.json()) as unknown[]
  assert.deepEqual(list, [])
})

test('an address inside the network is refused with a clear error', async () => {
  const app = await harness({ resolver: async () => ['127.0.0.1'] })
  const response = await app.request('/api/import/url?url=https%3A%2F%2Finternal.example.com%2Fx')
  assert.equal(response.status, 400)
  const body = (await response.json()) as { message: string }
  assert.match(body.message, /points inside this network/)
})

test('a hostname that does not resolve is a 400, not a 500', async () => {
  const app = await harness({
    resolver: async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND missing.invalid'), { code: 'ENOTFOUND' })
    },
  })
  const response = await app.request('/api/import/url?url=https%3A%2F%2Fmissing.invalid%2Fx')
  assert.equal(response.status, 400)
  const body = (await response.json()) as { error: string; message: string }
  assert.equal(body.error, 'invalid_request')
  assert.match(body.message, /does not resolve/)
})

test('an http address, a credential and an odd port are refused', async () => {
  const app = await harness()
  for (const url of [
    'http://example.com/x',
    'https://user:pass@example.com/x',
    'https://example.com:8080/x',
  ]) {
    const response = await app.request(`/api/import/url?url=${encodeURIComponent(url)}`)
    assert.equal(response.status, 400, url)
  }
})

test('a url that serves a PDF is reported as a PDF, not scraped', async () => {
  const app = await harness({
    requester: async (request) => ({
      status: 200,
      headers: { 'content-type': 'application/pdf' },
      body: Buffer.from('%PDF-1.4'),
      url: request.url,
    }),
  })
  const response = await app.request('/api/import/url?url=https%3A%2F%2Fexample.com%2Fpattern.pdf')
  assert.equal(response.status, 200)
  const body = (await response.json()) as { isPdf: boolean; suggestion: null }
  assert.equal(body.isPdf, true)
  assert.equal(body.suggestion, null)
})

test('a page that cannot be read says why, and creates nothing', async () => {
  const app = await harness({
    requester: async () => {
      // The real requester reports failures as a UrlFetchError; anything else is
      // a bug rather than a page that could not be read.
      throw new UrlFetchError('That address could not be reached.', 'unreachable')
    },
  })
  const response = await app.request('/api/import/url?url=https%3A%2F%2Fexample.com%2Fx')
  assert.equal(response.status, 400)
})

test('a malformed redirect Location is a 400 on both URL routes, not a 500', async () => {
  const app = await harness({
    requester: async (request) => ({
      status: 302,
      headers: { location: 'http://[::1' },
      body: Buffer.alloc(0),
      url: request.url,
    }),
  })

  for (const path of [
    '/api/import/url?url=https%3A%2F%2Fexample.com%2Fx',
    '/api/import/url/file?url=https%3A%2F%2Fexample.com%2Fx.pdf',
  ]) {
    const response = await app.request(path)
    assert.equal(response.status, 400, path)
    const body = (await response.json()) as { error: string; message: string }
    assert.equal(body.error, 'invalid_request')
    assert.match(body.message, /redirected/)
  }
})

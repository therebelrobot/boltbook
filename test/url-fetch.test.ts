import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_REDIRECTS,
  UrlFetchError,
  fetchFile,
  fetchPage,
  isBlockedAddress,
  parseFetchableUrl,
  resolvePublicAddress,
  type FetchRequestOptions,
  type FetchResponse,
  type Resolver,
} from '../server/urlFetch'

/**
 * The fetch guard (v2-plan §19). This is the app making a request to a host
 * the person did not type, so it is an SSRF surface aimed at the box's own
 * network. Every test here uses a **stub resolver and a stub request** — the
 * suite makes no network calls at all.
 */

const PUBLIC = '93.184.216.34'
const resolver = (...addresses: string[]): Resolver => async () => addresses

const requesterReturning = (response: Partial<FetchResponse>): { requester: (options: FetchRequestOptions) => Promise<FetchResponse>; seen: FetchRequestOptions[] } => {
  const seen: FetchRequestOptions[] = []
  return {
    seen,
    requester: async (options) => {
      seen.push(options)
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: Buffer.from('<html></html>'),
        url: options.url,
        ...response,
      }
    },
  }
}

test('private, loopback and other reserved addresses are refused', () => {
  for (const address of [
    '127.0.0.1',
    '127.13.2.9',
    '10.0.0.5',
    '172.16.4.4',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '225.1.2.3',
    '232.10.20.30',
    '239.255.255.255',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    // The URL parser rewrites the dotted spelling into hex groups.
    '::ffff:7f00:1',
    '::ffff:0a00:0001',
    '::ffff:c0a8:1',
    '::7f00:1',
  ]) {
    assert.equal(isBlockedAddress(address), true, `${address} should be blocked`)
  }
})

test('the whole multicast range is refused, not just 224.x.x.x', () => {
  for (let first = 224; first <= 239; first += 1) {
    const address = `${first}.1.2.3`
    assert.equal(isBlockedAddress(address), true, `${address} should be blocked`)
  }
  assert.equal(isBlockedAddress('240.0.0.1'), true, 'reserved addresses past the range are still blocked')
})

test('the whole IPv6 link-local range is refused, not just fe80::/16', () => {
  // Link-local unicast is fe80::/10: the second hextet runs 0x8000-0xbfff.
  for (const prefix of ['fe80', 'fe90', 'fea0', 'feb0']) {
    for (const suffix of ['::1', '::ffff', '::1234:5678:9abc:def0']) {
      const address = `${prefix}${suffix}`
      assert.equal(isBlockedAddress(address), true, `${address} should be blocked`)
    }
  }
  assert.equal(isBlockedAddress('febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff'), true, 'the last link-local address is blocked')
})

test('a hostname resolving into the IPv6 link-local range is refused end to end', async () => {
  const url = parseFetchableUrl('https://example.com/x')
  await assert.rejects(
    resolvePublicAddress(url, resolver('feb0::1')),
    (error: unknown) => error instanceof UrlFetchError && error.code === 'address_not_allowed',
  )
  const { requester, seen } = requesterReturning({})
  await assert.rejects(() => fetchPage('https://example.com/x', { resolver: resolver('feb0::1'), requester }), /points inside this network/)
  assert.equal(seen.length, 0, 'no request may reach a link-local address')
})

test('the whole IPv6 site-local range is refused', () => {
  // Site-local is fec0::/10: the second hextet runs 0xc000-0xffff.
  for (const prefix of ['fec0', 'fed0', 'fee0', 'fef0', 'feff']) {
    for (const suffix of ['::1', '::ffff', '::1234:5678:9abc:def0']) {
      const address = `${prefix}${suffix}`
      assert.equal(isBlockedAddress(address), true, `${address} should be blocked`)
    }
  }
  assert.equal(isBlockedAddress('feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'), true, 'the last site-local address is blocked')
})

test('a hostname resolving to a multicast address is refused end to end', async () => {
  const url = parseFetchableUrl('https://example.com/x')
  await assert.rejects(
    resolvePublicAddress(url, resolver('225.1.2.3')),
    (error: unknown) => error instanceof UrlFetchError && error.code === 'address_not_allowed',
  )
})

test('public addresses are allowed', () => {
  for (const address of [
    '93.184.216.34',
    '8.8.8.8',
    '1.1.1.1',
    '2606:2800:220:1:248:1893:25c8:1946',
    '::ffff:808:808',
  ]) {
    assert.equal(isBlockedAddress(address), false, `${address} should be allowed`)
  }
})

test('a dotted IPv4-mapped URL is refused after the URL parser normalises it', async () => {
  const raw = 'https://[::ffff:127.0.0.1]/secret'
  const url = parseFetchableUrl(raw)
  assert.equal(url.hostname, '::ffff:7f00:1')
  await assert.rejects(() => resolvePublicAddress(url, resolver(url.hostname)), /points inside this network/)

  const { requester, seen } = requesterReturning({})
  await assert.rejects(() => fetchPage(raw, { resolver: resolver(url.hostname), requester }), /points inside this network/)
  assert.equal(seen.length, 0, 'no request may reach the loopback address')
})

test('IPv4-translated and NAT64 addresses cannot hide a private IPv4 in hex form', () => {
  // The same embedded v4 written as dotted groups is already refused by the
  // dotted regex; the hex form is what `new URL()` and resolvers actually give
  // the guard, and it must be refused too.
  for (const address of [
    '::ffff:0:7f00:1', // IPv4-translated 127.0.0.1
    '::ffff:0:c0a8:1', // IPv4-translated 192.168.0.1
    '::ffff:0:0a00:1', // IPv4-translated 10.0.0.1
    '64:ff9b::7f00:1', // NAT64 well-known prefix, 127.0.0.1
    '64:ff9b::c0a8:1', // NAT64 well-known prefix, 192.168.0.1
    '64:ff9b::0a00:1', // NAT64 well-known prefix, 10.0.0.1
    '64:ff9b:1::7f00:1', // NAT64 local-use prefix, 127.0.0.1
  ]) {
    assert.equal(isBlockedAddress(address), true, `${address} should be blocked`)
  }

  // The dotted spellings of the same addresses stay blocked.
  for (const address of ['::ffff:0:127.0.0.1', '64:ff9b::127.0.0.1', '64:ff9b::192.168.0.1']) {
    assert.equal(isBlockedAddress(address), true, `${address} should be blocked`)
  }

  // A translation address carrying a public v4 is still allowed.
  assert.equal(isBlockedAddress('64:ff9b::5db8:d822'), false, '93.184.216.34 behind NAT64 should be allowed')
  assert.equal(isBlockedAddress('::ffff:0:5db8:d822'), false, '93.184.216.34 translated should be allowed')
})

test('a hostname resolving to a NAT64 address with a private IPv4 is refused end to end', async () => {
  const url = parseFetchableUrl('https://example.com/x')
  await assert.rejects(
    resolvePublicAddress(url, resolver('64:ff9b::7f00:1')),
    (error: unknown) => error instanceof UrlFetchError && error.code === 'address_not_allowed',
  )
  const { requester, seen } = requesterReturning({})
  await assert.rejects(() => fetchPage('https://example.com/x', { resolver: resolver('64:ff9b::7f00:1'), requester }), /points inside this network/)
  assert.equal(seen.length, 0, 'no request may reach a NAT64 address hiding loopback')
})

test('6to4 and Teredo addresses cannot hide a private IPv4', () => {
  for (const address of [
    '2002:7f00:1::', // 6to4, 127.0.0.1
    '2002:0a00:1::', // 6to4, 10.0.0.1
    '2002:c0a8:101::', // 6to4, 192.168.1.1
    '2001:0:4136:e378:8000:63bf:80ff:fffe', // Teredo, 127.0.0.1
    '2001:0:4136:e378:8000:63bf:f5ff:fffe', // Teredo, 10.0.0.1
    '2001:0:4136:e378:8000:63bf:3f57:fefe', // Teredo, 192.168.1.1
  ]) {
    assert.equal(isBlockedAddress(address), true, `${address} should be blocked`)
  }

  // Public embedded v4 addresses stay allowed, like NAT64.
  assert.equal(isBlockedAddress('2002:5db8:d822::'), false, '93.184.216.34 in 6to4 should be allowed')
  assert.equal(isBlockedAddress('2001:0:4136:e378:8000:63bf:a247:27dd'), false, '93.184.216.34 in Teredo should be allowed')
})

test('a hostname resolving to a site-local, 6to4 or Teredo private address is refused end to end', async () => {
  for (const address of [
    'fec0::1',
    '2002:7f00:1::',
    '2001:0:4136:e378:8000:63bf:80ff:fffe',
  ]) {
    const url = parseFetchableUrl('https://example.com/x')
    await assert.rejects(
      resolvePublicAddress(url, resolver(address)),
      (error: unknown) => error instanceof UrlFetchError && error.code === 'address_not_allowed',
      address,
    )
    const { requester, seen } = requesterReturning({})
    await assert.rejects(
      () => fetchPage('https://example.com/x', { resolver: resolver(address), requester }),
      /points inside this network/,
      address,
    )
    assert.equal(seen.length, 0, `no request may reach ${address}`)

    const { requester: fileRequester, seen: fileSeen } = requesterReturning({})
    await assert.rejects(
      () => fetchFile('https://example.com/x.pdf', { resolver: resolver(address), requester: fileRequester }),
      /points inside this network/,
      address,
    )
    assert.equal(fileSeen.length, 0, `no PDF request may reach ${address}`)
  }
})

test('a redirect to a dotted IPv4-mapped address is refused on the redirect hop', async () => {
  const redirectResolver: Resolver = async (hostname) => (hostname === 'example.com' ? [PUBLIC] : ['::ffff:7f00:1'])
  const toMapped = async (options: FetchRequestOptions): Promise<FetchResponse> => ({
    status: 302,
    headers: { location: 'https://[::ffff:127.0.0.1]/secret' },
    body: Buffer.alloc(0),
    url: options.url,
  })
  await assert.rejects(
    () => fetchPage('https://example.com/pattern', { resolver: redirectResolver, requester: toMapped }),
    /points inside this network/,
  )
})

test('only https, with no credentials and no odd ports', () => {
  assert.throws(() => parseFetchableUrl('http://example.com/pattern'), /https/)
  assert.throws(() => parseFetchableUrl('ftp://example.com/x'), /https/)
  assert.throws(() => parseFetchableUrl('https://user:pass@example.com/x'), /username or password/)
  assert.throws(() => parseFetchableUrl('https://example.com:8080/x'), /port/)
  assert.throws(() => parseFetchableUrl('not a url'), /web address/)

  const good = parseFetchableUrl('https://example.com/patterns/archer')
  assert.equal(good.hostname, 'example.com')
  assert.equal(good.port, '')
  // An explicit 443 is the standard port, and the URL parser normalises it away.
  assert.equal(parseFetchableUrl('https://example.com:443/x').port, '')
})

test('a hostname that resolves inside the network is refused', async () => {
  const url = parseFetchableUrl('https://internal.example.com/pattern')
  await assert.rejects(() => resolvePublicAddress(url, resolver('127.0.0.1')), /points inside this network/)
  await assert.rejects(() => resolvePublicAddress(url, resolver('93.184.216.34', '10.0.0.1')), /points inside this network/)
})

test('a DNS lookup that fails is reported as unresolvable, not as a server error', async () => {
  const failing: Resolver = async () => {
    throw Object.assign(new Error('getaddrinfo ENOTFOUND missing.invalid'), { code: 'ENOTFOUND' })
  }
  const url = parseFetchableUrl('https://missing.invalid/pattern')
  await assert.rejects(
    () => resolvePublicAddress(url, failing),
    (error: unknown) => error instanceof UrlFetchError && error.code === 'no_address' && /does not resolve/.test(error.message),
  )
  const { requester, seen } = requesterReturning({})
  await assert.rejects(
    () => fetchPage('https://missing.invalid/pattern', { resolver: failing, requester }),
    (error: unknown) => error instanceof UrlFetchError && error.code === 'no_address',
  )
  assert.equal(seen.length, 0, 'no request may be made when the lookup failed')
})

test('the connection is pinned to the address that was checked', async () => {
  // DNS could answer differently a moment later; the request must still go to
  // the address that passed the check.
  const { requester, seen } = requesterReturning({})
  await fetchPage('https://example.com/pattern', { resolver: resolver(PUBLIC), requester })
  assert.equal(seen[0]!.address, PUBLIC)
  assert.equal(seen[0]!.url, 'https://example.com/pattern')
})

test('a redirect is re-checked, and a redirect into the network is refused', async () => {
  let hop = 0
  const requester = async (options: FetchRequestOptions): Promise<FetchResponse> => {
    hop += 1
    if (hop === 1) {
      return { status: 302, headers: { location: 'https://other.example.com/pattern' }, body: Buffer.alloc(0), url: options.url }
    }
    return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html></html>'), url: options.url }
  }
  await fetchPage('https://example.com/pattern', { resolver: resolver(PUBLIC), requester })

  // The second hop resolves to the local network.
  const toPrivate = async (options: FetchRequestOptions): Promise<FetchResponse> => ({
    status: 302,
    headers: { location: 'https://internal.example.com/pattern' },
    body: Buffer.alloc(0),
    url: options.url,
  })
  await assert.rejects(
    () => fetchPage('https://example.com/pattern', { resolver: resolver(PUBLIC, '127.0.0.1'), requester: toPrivate }),
    /points inside this network/,
  )
})

test('a redirect with a malformed Location is refused as a bad redirect, not a crash', async () => {
  for (const location of ['http://[::1', 'https://example.com:99999/', 'https://%zz']) {
    let requests = 0
    const requester = async (options: FetchRequestOptions): Promise<FetchResponse> => {
      requests += 1
      return { status: 302, headers: { location }, body: Buffer.alloc(0), url: options.url }
    }
    for (const fetch of [fetchPage, fetchFile]) {
      await assert.rejects(
        () => fetch('https://example.com/pattern', { resolver: resolver(PUBLIC), requester }),
        (error: unknown) => error instanceof UrlFetchError && error.code === 'bad_redirect',
        `${fetch.name} with Location ${location}`,
      )
    }
    assert.equal(requests, 2, 'each fetch makes one request and stops before the malformed hop')
  }
})

test('redirects are capped', async () => {
  const requester = async (options: FetchRequestOptions): Promise<FetchResponse> => ({
    status: 302,
    headers: { location: '/next' },
    body: Buffer.alloc(0),
    url: options.url,
  })
  await assert.rejects(
    () => fetchPage('https://example.com/pattern', { resolver: resolver(PUBLIC), requester }),
    /redirected too many times/,
  )
})

test('a page that is not HTML is refused, and a PDF is reported as a PDF', async () => {
  const { requester } = requesterReturning({ headers: { 'content-type': 'application/json' } })
  await assert.rejects(() => fetchPage('https://example.com/x', { resolver: resolver(PUBLIC), requester }), /did not serve a web page/)

  const pdf = requesterReturning({ headers: { 'content-type': 'application/pdf' }, body: Buffer.from('%PDF-1.4') })
  const page = await fetchPage('https://example.com/pattern.pdf', { resolver: resolver(PUBLIC), requester: pdf.requester })
  assert.equal(page.isPdf, true)
  assert.equal(page.body, '', 'a PDF is not scraped')
})

test('an error status is reported, not swallowed', async () => {
  const { requester } = requesterReturning({ status: 404 })
  await assert.rejects(() => fetchPage('https://example.com/x', { resolver: resolver(PUBLIC), requester }), /answered 404/)
})

test('the request says what it wants, and carries no cookies', async () => {
  const { requester, seen } = requesterReturning({})
  await fetchPage('https://example.com/pattern', { resolver: resolver(PUBLIC), requester })
  const headers = seen[0]!.headers
  assert.match(String(headers.accept), /text\/html/)
  assert.equal('cookie' in headers, false)
  assert.equal('authorization' in headers, false)
})

test('a fetch that never resolves is a timeout, not a hang', async () => {
  const requester = async (): Promise<FetchResponse> => {
    throw new UrlFetchError('That address took too long to answer.', 'timeout')
  }
  await assert.rejects(() => fetchPage('https://example.com/x', { resolver: resolver(PUBLIC), requester }), /too long/)
})

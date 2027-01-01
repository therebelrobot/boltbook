import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'

/**
 * Fetching a page the person pasted (v2-plan §19).
 *
 * This is the app making a request to a host **the person did not type**, so it
 * is an SSRF surface aimed at the box's own network. The guard is the whole
 * point of this file:
 *
 * - `https:` only; no credentials in the URL; no non-standard ports.
 * - The hostname is resolved and **every** address it resolves to is checked;
 *   loopback, private, link-local, CGNAT, multicast and unique-local addresses
 *   are refused. The check runs again on every redirect.
 * - The connection is **pinned to the address that was checked** (a custom
 *   `lookup`), so a hostname that resolves to a public address and then to a
 *   private one — DNS rebinding — cannot get in after the check passed.
 * - 5 s connect, 10 s total, 2 MB body, `Accept: text/html`, no cookies.
 *
 * Nothing here is mocked in production; the tests inject a stub resolver and a
 * stub request, so the suite makes no network calls at all.
 */

export const MAX_REDIRECTS = 3
export const CONNECT_TIMEOUT_MS = 5_000
export const TOTAL_TIMEOUT_MS = 10_000
export const MAX_BODY_BYTES = 2 * 1024 * 1024
const USER_AGENT = 'boltbook'

export class UrlFetchError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = 'UrlFetchError'
  }
}

/** Resolve a hostname to every address it points at. */
export type Resolver = (hostname: string) => Promise<string[]>

export const systemResolver: Resolver = async (hostname) => {
  const addresses = await dnsLookup(hostname, { all: true })
  return addresses.map((entry) => entry.address)
}

/** Do the HTTP request itself — injected so the tests never touch a socket. */
export interface FetchRequestOptions {
  url: string
  /** The address the connection must use; the hostname is only for the Host header and TLS. */
  address: string
  headers: Record<string, string>
  connectTimeoutMs: number
  totalTimeoutMs: number
  /** The body cap for this fetch. */
  maxBytes: number
}

export interface FetchResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
  /** The URL the response actually came from, after redirects. */
  url: string
}

export type Requester = (options: FetchRequestOptions) => Promise<FetchResponse>

/**
 * Whether an address is one this app must never reach: the box itself, the
 * local network, or a carrier-grade NAT range that is not the public internet.
 */
export function isBlockedAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) return isBlockedIpv4(address)
  if (version === 6) return isBlockedIpv6(address)
  return true
}

function isBlockedIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number(part))
  const a = parts[0] ?? -1
  const b = parts[1] ?? -1
  if (a === 0) return true // "this network"
  if (a === 10) return true // private
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // link-local
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true // private
  if (a === 192 && b === 168) return true // private
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true // CGNAT
  if (a === 192 && b === 0) return true // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a >= 224 && a <= 239) return true // multicast (224.0.0.0/4)
  if (a >= 240) return true // reserved, and broadcast
  return false
}

/** Expand an IPv6 address into its eight 16-bit groups, or null if malformed. */
function expandIpv6(address: string): number[] | null {
  const halves = address.split('::')
  if (halves.length > 2) return null
  const parse = (part: string): number[] | null => {
    if (part === '') return []
    const groups = part.split(':').map((hextet) => Number.parseInt(hextet, 16))
    if (groups.some((group) => !Number.isFinite(group) || group < 0 || group > 0xffff)) return null
    return groups
  }
  const head = parse(halves[0] ?? '')
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : []
  if (!head || !tail) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const missing = 8 - head.length - tail.length
  if (missing < 1) return null
  return [...head, ...new Array<number>(missing).fill(0), ...tail]
}

const dottedFromGroups = (high: number, low: number): string =>
  `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`

/**
 * The v4 address embedded in an IPv6 address, in dotted form, or null when the
 * address is not one of the known prefixes that carries a v4 address. The URL
 * parser rewrites a dotted spelling to hex groups before the guard sees it, so
 * the hextets have to be read as well as the literal dotted form.
 *
 * Besides the mapped (`::ffff:a.b.c.d`) and compatible (`::a.b.c.d`) forms,
 * the IPv4-translated (`::ffff:0:a.b.c.d`) and NAT64 prefixes carry a v4
 * address in the last 32 bits. 6to4 (`2002::/16`) carries it in bits 16–47,
 * and Teredo (`2001:0::/32`) carries the client's v4 in the last 32 bits XOR
 * `0xffffffff`. A private v4 behind any of them must be refused just as it is
 * behind a mapped address.
 */
function embeddedIpv4(address: string): string | null {
  const groups = expandIpv6(address)
  if (!groups || groups.length !== 8) return null
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [number, number, number, number, number, number, number, number]
  const compatible = [g0, g1, g2, g3, g4, g5].every((group) => group === 0) // ::a.b.c.d
  const mapped = [g0, g1, g2, g3, g4].every((group) => group === 0) && g5 === 0xffff // ::ffff:a.b.c.d
  const translated = [g0, g1, g2, g3].every((group) => group === 0) && g4 === 0xffff && g5 === 0 // ::ffff:0:a.b.c.d
  const nat64 = g0 === 0x0064 && g1 === 0xff9b && [g2, g3, g4, g5].every((group) => group === 0) // 64:ff9b::/96
  const nat64Local = g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001 && [g3, g4, g5].every((group) => group === 0) // 64:ff9b:1::/48
  if (compatible || mapped || translated || nat64 || nat64Local) return dottedFromGroups(g6, g7)
  if (g0 === 0x2002) return dottedFromGroups(g1, g2) // 6to4: 2002:a.b.c.d::/48
  if (g0 === 0x2001 && g1 === 0x0000) return dottedFromGroups((~g6) & 0xffff, (~g7) & 0xffff) // Teredo client v4
  return null
}

function isBlockedIpv6(address: string): boolean {
  const normalised = address.toLowerCase().split('%')[0]!
  if (normalised === '::' || normalised === '::1') return true // unspecified, loopback
  if (/^fe[89a-f]/.test(normalised)) return true // link-local (fe80::/10) and site-local (fec0::/10)
  if (/^f[cd]/.test(normalised)) return true // unique local (fc00::/7)
  if (normalised.startsWith('ff')) return true // multicast
  // IPv4-mapped and IPv4-compatible addresses hide a v4 address in v6 clothing.
  const dotted = normalised.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (dotted) return isBlockedIpv4(dotted.slice(1).join('.'))
  // `new URL()` normalises `::ffff:127.0.0.1` to `::ffff:7f00:1` before the
  // parseFetchableUrl result reaches this guard, so check the hextets too.
  const embedded = embeddedIpv4(normalised)
  return embedded !== null && isBlockedIpv4(embedded)
}

/** The parts of a URL this app will fetch, checked before anything is resolved. */
export interface FetchableUrl {
  href: string
  hostname: string
  port: string
}

export function parseFetchableUrl(raw: string): FetchableUrl {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new UrlFetchError('That does not look like a web address.', 'not_a_url')
  }
  if (url.protocol !== 'https:') {
    throw new UrlFetchError('Only https addresses can be read.', 'scheme_not_allowed')
  }
  if (url.username !== '' || url.password !== '') {
    throw new UrlFetchError('An address with a username or password in it cannot be read.', 'credentials_not_allowed')
  }
  if (url.port !== '' && url.port !== '443') {
    throw new UrlFetchError('Only the standard https port can be read.', 'port_not_allowed')
  }
  return { href: url.toString(), hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port }
}

/**
 * Resolve a hostname and check every address it points at. The returned address
 * is the one the connection is pinned to, so it cannot change afterwards.
 */
export async function resolvePublicAddress(url: FetchableUrl, resolver: Resolver): Promise<string> {
  let addresses: string[]
  try {
    addresses = await resolver(url.hostname)
  } catch (error) {
    // DNS failures (ENOTFOUND, EAI_AGAIN, …) are a bad address, not a server
    // fault: report them as the same clear refusal as an empty answer.
    if (error instanceof UrlFetchError) throw error
    throw new UrlFetchError('That address does not resolve.', 'no_address')
  }
  if (addresses.length === 0) {
    throw new UrlFetchError('That address does not resolve.', 'no_address')
  }
  for (const address of addresses) {
    if (isBlockedAddress(address)) {
      throw new UrlFetchError(
        'That address points inside this network, so it cannot be read.',
        'address_not_allowed',
      )
    }
  }
  return addresses[0]!
}

/** The real request, over https, with the address pinned and the limits applied. */
export const systemRequester: Requester = (options) =>
  new Promise<FetchResponse>((resolve, reject) => {
    const url = new URL(options.url)
    const started = Date.now()
    const request = httpsRequest(
      {
        protocol: 'https:',
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { ...options.headers, host: url.host },
        // The pinned address: the connection goes here whatever DNS says now.
        lookup: (_hostname, _options, callback) => {
          callback(null, options.address, isIP(options.address))
        },
        timeout: options.connectTimeoutMs,
        // No proxy environment variables: this connects where the address says.
        agent: undefined,
      },
      (response) => {
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > options.maxBytes) {
            request.destroy()
            reject(new UrlFetchError('That page is too large to read.', 'body_too_large'))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
            url: options.url,
          })
        })
      },
    )
    request.on('timeout', () => {
      request.destroy()
      reject(new UrlFetchError('That address took too long to answer.', 'timeout'))
    })
    request.on('error', (error: Error) => {
      reject(new UrlFetchError(`That address could not be reached: ${error.message}`, 'unreachable'))
    })
    // The total budget, whatever the socket does.
    const timer = setTimeout(() => {
      request.destroy()
      reject(new UrlFetchError('That address took too long to answer.', 'timeout'))
    }, options.totalTimeoutMs - (Date.now() - started))
    timer.unref?.()
  })

export interface FetchPageOptions {
  resolver?: Resolver
  requester?: Requester
  maxRedirects?: number
  /** How much body to accept. A page is 2 MB; a pattern PDF may be larger. */
  maxBytes?: number
}

/**
 * Resolve a redirect's Location against the URL that answered. A malformed
 * header is untrusted input from the upstream: report it as a redirect refusal,
 * never let a plain URL parse error become a 500.
 */
function redirectTarget(location: string, baseHref: string): FetchableUrl {
  let resolved: string
  try {
    resolved = new URL(location, baseHref).toString()
  } catch {
    throw new UrlFetchError('That address redirected to an address that cannot be read.', 'bad_redirect')
  }
  return parseFetchableUrl(resolved)
}

/**
 * The bytes of a file at a URL — a pattern PDF. The same guard as a page: the
 * bytes never travel through the browser, so the check is the only thing
 * between a pasted address and this box's network.
 */
export async function fetchFile(rawUrl: string, options: FetchPageOptions = {}): Promise<FetchedFile> {
  const resolver = options.resolver ?? systemResolver
  const requester = options.requester ?? systemRequester
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES

  let current = parseFetchableUrl(rawUrl)
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const address = await resolvePublicAddress(current, resolver)
    const response = await requester({
      url: current.href,
      address,
      headers: { accept: 'application/pdf,*/*', 'user-agent': USER_AGENT, 'accept-encoding': 'identity' },
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      totalTimeoutMs: TOTAL_TIMEOUT_MS,
      maxBytes,
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location
      const next = Array.isArray(location) ? location[0] : location
      if (!next) throw new UrlFetchError('That address redirected nowhere.', 'bad_redirect')
      current = redirectTarget(next, current.href)
      continue
    }
    if (response.status >= 400) {
      throw new UrlFetchError(`That address answered ${response.status}.`, 'bad_status')
    }
    return {
      url: response.url,
      status: response.status,
      contentType: String(response.headers['content-type'] ?? 'application/octet-stream'),
      body: response.body,
    }
  }
  throw new UrlFetchError('That address redirected too many times.', 'too_many_redirects')
}

/** What a fetched page gives back. */
export interface FetchedFile {
  url: string
  status: number
  contentType: string
  body: Buffer
}

export interface FetchedPage {
  url: string
  status: number
  contentType: string
  body: string
  /** True when the page is a PDF rather than something to scrape. */
  isPdf: boolean
}

/**
 * Fetch a page, following redirects — each hop re-checked, because a redirect
 * is a fresh request to a host nobody vetted.
 */
export async function fetchPage(rawUrl: string, options: FetchPageOptions = {}): Promise<FetchedPage> {
  const resolver = options.resolver ?? systemResolver
  const requester = options.requester ?? systemRequester
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES

  let current = parseFetchableUrl(rawUrl)
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const address = await resolvePublicAddress(current, resolver)
    const response = await requester({
      url: current.href,
      address,
      headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': USER_AGENT, 'accept-encoding': 'identity' },
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      totalTimeoutMs: TOTAL_TIMEOUT_MS,
      maxBytes,
    })

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location
      const next = Array.isArray(location) ? location[0] : location
      if (!next) throw new UrlFetchError('That address redirected nowhere.', 'bad_redirect')
      // A relative redirect is resolved against the URL it came from.
      current = redirectTarget(next, current.href)
      continue
    }

    const contentType = String(response.headers['content-type'] ?? '')
    const isPdf = contentType.toLowerCase().includes('application/pdf')
    if (response.status >= 400) {
      throw new UrlFetchError(`That address answered ${response.status}.`, 'bad_status')
    }
    if (!isPdf && contentType && !contentType.toLowerCase().includes('text/html')) {
      throw new UrlFetchError('That address did not serve a web page.', 'not_html')
    }
    return {
      url: response.url,
      status: response.status,
      contentType,
      body: isPdf ? '' : response.body.toString('utf8'),
      isPdf,
    }
  }

  throw new UrlFetchError('That address redirected too many times.', 'too_many_redirects')
}

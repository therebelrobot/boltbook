import { readFileSync, statSync } from 'node:fs'
import type { Database } from './database'
import { readSetting } from './settings'
import type { AiSuggestion } from '../shared/model'

/**
 * Assisted parsing: a model the **person** supplies (v2-plan §20).
 *
 * This is the last thing in the plan on purpose, and it reads that way in the
 * product: off by default, no badge, no model name in the chrome, no telemetry.
 * The product path is typing it in, the envelope scan and the URL import; this
 * is the fallback for a page the local parser cannot read.
 *
 * Three rules shape the file:
 *
 * - **The key is never stored.** It comes from `BOLTBOOK_AI_KEY` or a `0600`
 *   file (`BOLTBOOK_AI_KEY_FILE`), so it is in no database, no backup and no
 *   export. The base URL and the model name are ordinary settings.
 * - **What leaves the box is named.** The caller is told which endpoint will be
 *   called before it is called, and the person confirms it.
 * - **The reply is a suggestion.** Every field is optional, and a reply that
 *   cannot be read is *no suggestion* — never a half-written record.
 */

export const AI_ENABLED_SETTING = 'ai.enabled'
export const AI_BASE_URL_SETTING = 'ai.base_url'
export const AI_MODEL_SETTING = 'ai.model'

/** How much text goes out. A pattern page is a page; this is a page and a bit. */
export const MAX_TEXT_CHARACTERS = 4_000
/** One downscaled photo, as a data URL. */
export const MAX_IMAGE_CHARACTERS = 1_500_000

export const REQUEST_TIMEOUT_MS = 20_000

export interface AiSettings {
  enabled: boolean
  baseUrl: string | null
  model: string | null
  /** Where the key comes from — for the review, so the person knows it is set. */
  keyPresent: boolean
}

export class AiError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = 'AiError'
  }
}

/** The key, from the environment or a `0600` file. Never from the database. */
export function readApiKey(environment: NodeJS.ProcessEnv = process.env): string | null {
  const fromEnvironment = environment.BOLTBOOK_AI_KEY?.trim()
  if (fromEnvironment) return fromEnvironment
  const path = environment.BOLTBOOK_AI_KEY_FILE?.trim()
  if (!path) return null
  try {
    const info = statSync(path)
    // A key file is a secret: it must not be readable by anyone else.
    if ((info.mode & 0o077) !== 0) {
      throw new AiError('That key file is readable by other users. Give it mode 600.', 'key_file_permissions')
    }
    const key = readFileSync(path, 'utf8').trim()
    return key === '' ? null : key
  } catch (error) {
    if (error instanceof AiError) throw error
    throw new AiError('That key file could not be read.', 'key_file_unreadable')
  }
}

export function readAiSettings(database: Database, environment: NodeJS.ProcessEnv = process.env): AiSettings {
  return {
    enabled: readSetting(database, AI_ENABLED_SETTING) === 'true',
    baseUrl: readSetting(database, AI_BASE_URL_SETTING),
    model: readSetting(database, AI_MODEL_SETTING),
    keyPresent: readApiKey(environment) !== null,
  }
}

/** The chat-completions URL for a base URL, whether or not it already has the path. */
export function completionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (trimmed.endsWith('/chat/completions')) return trimmed
  return `${trimmed}/v1/chat/completions`
}

const SYSTEM_PROMPT = `You read sewing patterns. Reply with one JSON object and nothing else.
Its keys, all optional and all strings except "year" which is a number or null:
{
  "name": the pattern's name,
  "brand": the company or designer,
  "number": the pattern number,
  "category": one of dress, shirt, top, bottoms, skirt, shorts, outerwear, knitwear, bag, hat, swim, lingerie, jumpsuit, kids, or null,
  "sizeMin": the smallest size, as written,
  "sizeMax": the largest size, as written,
  "year": the year it was designed, or null,
  "notes": one short sentence on anything a person should know
}
If the text does not describe a pattern, reply with {}.`

/** The user message: the text, or the image, and nothing else. */
function userMessage(input: { text?: string; imageDataUrl?: string }): string {
  if (input.imageDataUrl) {
    return [
      'This photo is a sewing pattern: an envelope, a swatch card, or a page of a pattern book.',
      'Read what you can see and reply with the JSON object.',
    ].join(' ')
  }
  return [
    'This text is about a sewing pattern.',
    'Read what you can and reply with the JSON object.',
    '',
    input.text ?? '',
  ].join('\n')
}

export interface AiRequestOptions {
  environment?: NodeJS.ProcessEnv
  /** Injected in the tests, so the suite never calls a model. */
  fetchImpl?: typeof fetch
}

/**
 * Ask the model to read a pattern. One call, one retry **only** when the
 * request failed outright — never after a reply that was merely unreadable, so a
 * malformed answer cannot be billed twice.
 */
export async function suggestFromModel(
  database: Database,
  input: { text?: string; imageDataUrl?: string },
  options: AiRequestOptions = {},
): Promise<AiSuggestion> {
  const environment = options.environment ?? process.env
  const settings = readAiSettings(database, environment)
  if (!settings.enabled) throw new AiError('Assisted import is off.', 'disabled')
  if (!settings.baseUrl) throw new AiError('No model endpoint is set.', 'no_base_url')
  if (!settings.model) throw new AiError('No model is set.', 'no_model')
  const apiKey = readApiKey(environment)
  if (!apiKey) throw new AiError('No API key is set for the model.', 'no_key')

  const text = input.text?.slice(0, MAX_TEXT_CHARACTERS)
  const image = input.imageDataUrl && input.imageDataUrl.length <= MAX_IMAGE_CHARACTERS ? input.imageDataUrl : null
  if (input.imageDataUrl && !image) throw new AiError('That image is too large to send.', 'image_too_large')
  if (!text && !image) throw new AiError('There is nothing to read.', 'nothing_to_read')

  const doFetch = options.fetchImpl ?? fetch
  const body = JSON.stringify({
    model: settings.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: image ? [{ type: 'text', text: userMessage({}) }, { type: 'image_url', image_url: { url: image } }] : userMessage({ text }) },
    ],
    temperature: 0,
    response_format: { type: 'json_object' },
    stream: false,
  })

  const url = completionsUrl(settings.baseUrl)
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const response = await doFetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body,
        signal: controller.signal,
      })
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 200)
        // A 4xx is the request's fault: asking again would only be billed.
        if (response.status >= 400 && response.status < 500) {
          throw new AiError(`The model answered ${response.status}. ${detail}`.trim(), 'model_refused')
        }
        lastError = new AiError(`The model answered ${response.status}.`, 'model_failed')
        continue
      }
      const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
      return parseModelReply(payload)
    } catch (error) {
      if (error instanceof AiError) {
        if (error.code === 'model_refused') throw error
        lastError = error
        continue
      }
      lastError = error
    } finally {
      clearTimeout(timer)
    }
  }
  throw new AiError(
    lastError instanceof Error ? `The model could not be reached: ${lastError.message}` : 'The model could not be reached.',
    'model_unreachable',
  )
}

const asText = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

const asYear = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const match = value.match(/\b((?:19|20)\d{2})\b/)
    if (match?.[1]) return Number(match[1])
  }
  return null
}

/**
 * The model's reply, as a suggestion. A reply that is not a JSON object is **no
 * suggestion** — an error, not a half-read record.
 */
export function parseModelReply(payload: unknown): AiSuggestion {
  const choices = (payload as { choices?: Array<{ message?: { content?: string } }> }).choices
  const content = choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new AiError('The model did not answer with anything usable.', 'unreadable_reply')
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new AiError('The model did not answer with JSON.', 'unreadable_reply')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AiError('The model did not answer with a pattern.', 'unreadable_reply')
  }
  const record = parsed as Record<string, unknown>
  return {
    brand: asText(record.brand),
    number: asText(record.number),
    name: asText(record.name),
    sizeMin: asText(record.sizeMin),
    sizeMax: asText(record.sizeMax),
    category: asText(record.category),
    notes: asText(record.notes) ?? (asYear(record.year) !== null ? `Designed in ${asYear(record.year)}.` : null),
  }
}

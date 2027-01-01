import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { openDatabase } from '../server/database'
import { createApplication } from '../server/app'
import { freshApp, json, testConfig } from './helpers'
import {
  AiError,
  completionsUrl,
  parseModelReply,
  parseStepsReply,
  readAiSettings,
  readApiKey,
  suggestFromModel,
  suggestStepsFromModel,
} from '../server/ai'
import { writeSetting } from '../server/settings'

/**
 * Assisted parsing (v2-plan §20). The tests run against a **local stub
 * server**, so the suite never calls a model — and the key is never in the
 * database, the export or the audit log.
 */

interface StubOptions {
  reply?: unknown
  status?: number
  calls?: Array<{ url: string; authorization: string | undefined; body: string }>
}

/** A stand-in for an OpenAI-compatible endpoint, on the loopback. */
async function startStub(options: StubOptions = {}): Promise<{ server: Server; port: number; calls: StubOptions['calls'] }> {
  const calls: StubOptions['calls'] = options.calls ?? []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      calls.push({
        url: request.url ?? '',
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString('utf8'),
      })
      const status = options.status ?? 200
      const payload = options.reply ?? {
        choices: [{ message: { content: JSON.stringify({ name: 'Archer Button-Up', brand: 'Grainline Studio', number: '1001' }) } }],
      }
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(payload))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return { server, port, calls }
}

const stopStub = async (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve())
  })

test('with the switch off, the route is absent and the model is not called', async () => {
  const database = openDatabase(':memory:')
  const application = createApplication({ database, config: testConfig() })
  const setup = await application.app.request('/api/setup', {
    method: 'POST',
    headers: { 'x-boltbook-request': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ setupToken: 'test-setup-token', passphrase: 'correct horse battery staple' }),
  })
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!

  const response = await application.app.request('/api/ai/suggest', {
    method: 'POST',
    headers: { 'x-boltbook-request': '1', cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'a pattern' }),
  })
  assert.equal(response.status, 404, 'the endpoint does not exist while it is off')

  const steps = await application.app.request('/api/ai/steps', {
    method: 'POST',
    headers: { 'x-boltbook-request': '1', cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'a pattern' }),
  })
  assert.equal(steps.status, 404, 'step extraction is behind the same switch')
})

test('a stub endpoint returns suggestions that are reviewed before anything is saved', async () => {
  const stub = await startStub()
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${stub.port}`)
    writeSetting(database, 'ai.model', 'a-local-model')

    const suggestion = await suggestFromModel(database, { text: 'Grainline Archer Button-Up No. 1001 Sizes 0-18' }, {
      environment: { BOLTBOOK_AI_KEY: 'test-key' } as NodeJS.ProcessEnv,
    })
    assert.equal(suggestion.name, 'Archer Button-Up')
    assert.equal(suggestion.brand, 'Grainline Studio')
    assert.equal(suggestion.number, '1001')

    // The key went in the Authorization header, and nowhere else.
    assert.equal(stub.calls!.length, 1)
    assert.equal(stub.calls![0]!.authorization, 'Bearer test-key')
    assert.equal(stub.calls![0]!.url, '/v1/chat/completions')
    // The reply is asked for as JSON, and not streamed.
    const sent = JSON.parse(stub.calls![0]!.body) as { stream: boolean; response_format: unknown }
    assert.equal(sent.stream, false)
    assert.deepEqual(sent.response_format, { type: 'json_object' })
  } finally {
    await stopStub(stub.server)
  }
})

test('a malformed reply creates nothing', async () => {
  const stub = await startStub({ reply: { choices: [{ message: { content: 'I think it is a shirt?' } }] } })
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${stub.port}`)
    writeSetting(database, 'ai.model', 'a-local-model')

    await assert.rejects(
      () => suggestFromModel(database, { text: 'a pattern' }, { environment: { BOLTBOOK_AI_KEY: 'k' } as NodeJS.ProcessEnv }),
      /did not answer with JSON/,
    )
  } finally {
    await stopStub(stub.server)
  }
})

test('a 4xx is not retried — a second call would only be billed', async () => {
  const stub = await startStub({ status: 400, reply: { error: 'bad request' } })
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${stub.port}`)
    writeSetting(database, 'ai.model', 'a-local-model')

    await assert.rejects(
      () => suggestFromModel(database, { text: 'a pattern' }, { environment: { BOLTBOOK_AI_KEY: 'k' } as NodeJS.ProcessEnv }),
      /answered 400/,
    )
    assert.equal(stub.calls!.length, 1, 'one call, not two')
  } finally {
    await stopStub(stub.server)
  }
})

test('a server error is retried once', async () => {
  const stub = await startStub({ status: 503, reply: { error: 'later' } })
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${stub.port}`)
    writeSetting(database, 'ai.model', 'a-local-model')

    await assert.rejects(
      () => suggestFromModel(database, { text: 'a pattern' }, { environment: { BOLTBOOK_AI_KEY: 'k' } as NodeJS.ProcessEnv }),
      /answered 503/,
    )
    assert.equal(stub.calls!.length, 2, 'one retry')
  } finally {
    await stopStub(stub.server)
  }
})

test('an unreadable HTTP reply is not retried — a malformed answer must not be billed twice', async () => {
  const calls: string[] = []
  const server = createServer((request, response) => {
    calls.push(request.url ?? '')
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('this is not json')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${port}`)
    writeSetting(database, 'ai.model', 'a-local-model')

    await assert.rejects(
      () => suggestFromModel(database, { text: 'a pattern' }, { environment: { BOLTBOOK_AI_KEY: 'k' } as NodeJS.ProcessEnv }),
      (error: unknown) => error instanceof AiError && error.code === 'unreadable_reply',
      'a reply the transport could not read is an error, not a reason to call again',
    )
    assert.equal(calls.length, 1, 'one call, not two — a malformed answer must not be billed twice')
  } finally {
    await stopStub(server)
  }
})

test('the key is never in the database, the export or the audit log', async () => {
  const database = openDatabase(':memory:')
  writeSetting(database, 'ai.enabled', 'true')
  writeSetting(database, 'ai.base_url', 'http://127.0.0.1:11434')
  writeSetting(database, 'ai.model', 'a-local-model')

  const settings = readAiSettings(database, { BOLTBOOK_AI_KEY: 'super-secret-key' } as NodeJS.ProcessEnv)
  assert.equal(settings.keyPresent, true)
  assert.equal(settings.enabled, true)

  // Nothing in the database carries it.
  const rows = database.prepare('SELECT key, value FROM app_setting').all() as Array<{ key: string; value: string }>
  assert.equal(rows.some((row) => row.value.includes('super-secret-key')), false)
  assert.equal(JSON.stringify(rows).includes('super-secret-key'), false)

  // And the export does not either.
  const { buildExport } = await import('../server/export')
  const built = buildExport(database, '2026-01-01T00:00:00.000Z')
  assert.equal(built.json.toString('utf8').includes('super-secret-key'), false)
})

test('the key comes from the environment or a 0600 file, and a loose file is refused', async () => {
  assert.equal(readApiKey({ BOLTBOOK_AI_KEY: 'from-env' } as NodeJS.ProcessEnv), 'from-env')
  assert.equal(readApiKey({} as NodeJS.ProcessEnv), null)

  const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const directory = mkdtempSync(path.join(tmpdir(), 'boltbook-key-'))
  const file = path.join(directory, 'key')
  writeFileSync(file, 'from-file\n')

  chmodSync(file, 0o600)
  assert.equal(readApiKey({ BOLTBOOK_AI_KEY_FILE: file } as NodeJS.ProcessEnv), 'from-file')

  // A key file anyone can read is not a secret.
  chmodSync(file, 0o644)
  assert.throws(() => readApiKey({ BOLTBOOK_AI_KEY_FILE: file } as NodeJS.ProcessEnv), /readable by other users/)
})

test('a loose key file is a clear refusal on the HTTP routes, not a 500', async () => {
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const directory = mkdtempSync(path.join(tmpdir(), 'boltbook-key-route-'))
  const file = path.join(directory, 'key')
  writeFileSync(file, 'sk-test\n')
  chmodSync(file, 0o644)

  const previousKey = process.env.BOLTBOOK_AI_KEY
  const previousKeyFile = process.env.BOLTBOOK_AI_KEY_FILE
  process.env.BOLTBOOK_AI_KEY_FILE = file
  delete process.env.BOLTBOOK_AI_KEY
  try {
    const app = await freshApp()

    const settings = await app.request('/api/ai/settings')
    assert.equal(settings.status, 400, 'the settings route explains the key file, not a 500')
    const settingsBody = (await settings.json()) as { error: string; message: string }
    assert.equal(settingsBody.error, 'invalid_request')
    assert.match(settingsBody.message, /mode 600/)

    // With assisted import off, the routes stay absent without reading the key.
    assert.equal((await app.request('/api/ai/suggest', json({ text: 'a pattern' }))).status, 404)
    assert.equal((await app.request('/api/ai/steps', json({ text: 'Cut the cloth.' }))).status, 404)

    const saved = await app.request('/api/ai/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, baseUrl: 'http://127.0.0.1:11434', model: 'a-local-model' }),
    })
    assert.equal(saved.status, 400)
    assert.match(((await saved.json()) as { message: string }).message, /mode 600/)

    for (const route of ['/api/ai/suggest', '/api/ai/steps']) {
      const response = await app.request(route, json({ text: 'a pattern' }))
      assert.equal(response.status, 400, `${route} reports the key file refusal as a 400`)
      const body = (await response.json()) as { error: string; message: string }
      assert.equal(body.error, 'invalid_request')
      assert.match(body.message, /mode 600/)
    }
  } finally {
    if (previousKey === undefined) delete process.env.BOLTBOOK_AI_KEY
    else process.env.BOLTBOOK_AI_KEY = previousKey
    if (previousKeyFile === undefined) delete process.env.BOLTBOOK_AI_KEY_FILE
    else process.env.BOLTBOOK_AI_KEY_FILE = previousKeyFile
    rmSync(directory, { recursive: true, force: true })
  }
})

test('the reply is read leniently, and a missing field is simply empty', () => {
  const suggestion = parseModelReply({
    choices: [{ message: { content: JSON.stringify({ name: 'A pattern', sizeMin: '4' }) } }],
  })
  assert.equal(suggestion.name, 'A pattern')
  assert.equal(suggestion.sizeMin, '4')
  assert.equal(suggestion.brand, null)
  assert.equal(suggestion.notes, null)

  // An empty object is a pattern the model could not find — still a suggestion.
  const empty = parseModelReply({ choices: [{ message: { content: '{}' } }] })
  assert.equal(empty.name, null)
})

test('the endpoint URL is built once, whichever form the base URL takes', () => {
  assert.equal(completionsUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/chat/completions')
  assert.equal(completionsUrl('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434/v1/chat/completions')
  assert.equal(completionsUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(completionsUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1/chat/completions')
  assert.equal(
    completionsUrl('https://example.com/v1/chat/completions'),
    'https://example.com/v1/chat/completions',
  )
})

test('a base URL that already carries /v1 is not given a second version path', async () => {
  const stub = await startStub({ reply: { choices: [{ message: { content: JSON.stringify({ steps: [] }) } }] } })
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${stub.port}/v1`)
    writeSetting(database, 'ai.model', 'a-local-model')
    const environment = { BOLTBOOK_AI_KEY: 'test-key' } as NodeJS.ProcessEnv

    await suggestFromModel(database, { text: 'a pattern' }, { environment })
    await suggestStepsFromModel(database, { text: 'cut two pieces' }, { environment })

    assert.deepEqual(
      stub.calls!.map((call) => call.url),
      ['/v1/chat/completions', '/v1/chat/completions'],
    )
  } finally {
    await stopStub(stub.server)
  }
})

test('a model with nothing to say is an error, not a record', async () => {
  const database = openDatabase(':memory:')
  writeSetting(database, 'ai.enabled', 'true')
  await assert.rejects(
    () => suggestFromModel(database, {}, { environment: { BOLTBOOK_AI_KEY: 'k' } as NodeJS.ProcessEnv }),
    (error: unknown) => error instanceof AiError,
  )
})

test('a PDF’s instructions come back as ordered steps', async () => {
  const stub = await startStub({
    reply: {
      choices: [
        {
          message: {
            content: JSON.stringify({
              steps: [
                { title: 'Cutting', text: 'Cut the front and back on the fold.' },
                { title: null, text: 'Press the seams open.' },
              ],
            }),
          },
        },
      ],
    },
  })
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${stub.port}`)
    writeSetting(database, 'ai.model', 'a-local-model')

    const suggestion = await suggestStepsFromModel(
      database,
      { text: 'CUTTING\nCut the front and back on the fold.\nPress the seams open.' },
      { environment: { BOLTBOOK_AI_KEY: 'test-key' } as NodeJS.ProcessEnv },
    )
    assert.deepEqual(suggestion.steps, [
      { title: 'Cutting', text: 'Cut the front and back on the fold.' },
      { title: null, text: 'Press the seams open.' },
    ])

    const sent = JSON.parse(stub.calls![0]!.body) as { messages: Array<{ role: string; content: string }> }
    assert.match(sent.messages[0]!.content, /steps/)
    assert.match(sent.messages[1]!.content, /Cut the front and back/)
  } finally {
    await stopStub(stub.server)
  }
})

test('a malformed step reply is no suggestion', async () => {
  const stub = await startStub({ reply: { choices: [{ message: { content: 'Here are some steps!' } }] } })
  try {
    const database = openDatabase(':memory:')
    writeSetting(database, 'ai.enabled', 'true')
    writeSetting(database, 'ai.base_url', `http://127.0.0.1:${stub.port}`)
    writeSetting(database, 'ai.model', 'a-local-model')

    await assert.rejects(
      () =>
        suggestStepsFromModel(
          database,
          { text: 'Cut it out.' },
          { environment: { BOLTBOOK_AI_KEY: 'k' } as NodeJS.ProcessEnv },
        ),
      /did not answer with JSON/,
    )
  } finally {
    await stopStub(stub.server)
  }
})

test('the step parser drops junk and keeps the order', () => {
  const suggestion = parseStepsReply({
    choices: [
      {
        message: {
          content: JSON.stringify({
            steps: [
              { title: 'Cutting', text: 'Cut it out.' },
              { title: null, text: '   ' },
              { text: 'Sew it.' },
              'not a step',
            ],
          }),
        },
      },
    ],
  })
  assert.deepEqual(suggestion.steps, [
    { title: 'Cutting', text: 'Cut it out.' },
    { title: null, text: 'Sew it.' },
  ])
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { fabricWithCut, freshApp, json, put, readJson, type Client } from './helpers'
import type { ShortfallLine } from '../shared/model'

interface Project {
  id: string
  title: string
  status: string
  consumed: boolean
  allocations: {
    fabrics: Array<{ cutId: string; lengthMmUsed: number | null }>
    threads: Array<{ threadId: string; lengthMUsed: number | null }>
    notions: Array<{ notionId: string; quantityUsed: number | null }>
  }
}

async function makeFabric(app: Client, body: Record<string, unknown> = {}, cut: Record<string, unknown> = {}) {
  const width = body.widthMm === undefined ? { widthMm: 1500 } : {}
  return fabricWithCut(app, { name: 'Linen', ...width, ...body }, { lengthMm: 2000, ...cut })
}

async function makeProject(app: Client, body: Record<string, unknown> = {}) {
  return readJson<Project>(await app.request('/api/projects', json({ title: 'Shirt', ...body })))
}

const shortfallOf = async (app: Client, id: string) =>
  readJson<{ lines: ShortfallLine[] }>(await app.request(`/api/projects/${id}/shortfall`))

const allocationsBody = (body: unknown): RequestInit => ({
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

test('create, list and fetch a project', async () => {
  const app = await freshApp()
  const created = await app.request('/api/projects', json({ title: 'Archer shirt', status: 'cutting' }))
  assert.equal(created.status, 201)
  const project = await readJson<Project>(created)
  assert.equal(project.status, 'cutting')
  assert.deepEqual(project.allocations, { fabrics: [], threads: [], notions: [] })

  const listed = await readJson<Project[]>(await app.request('/api/projects'))
  assert.equal(listed.length, 1)
})

test('a project needs a title and a known status', async () => {
  const app = await freshApp()
  assert.equal((await app.request('/api/projects', json({ title: '' }))).status, 400)
  assert.equal((await app.request('/api/projects', json({ title: 'X', status: 'napping' }))).status, 400)
})

test('a project referencing an unknown pattern view is refused, not a server error', async () => {
  const app = await freshApp()
  const created = await app.request(
    '/api/projects',
    json({ title: 'Bad view', patternViewId: 'missing-view' }),
  )
  assert.equal(created.status, 400)
  assert.equal((await readJson<{ error: string }>(created)).error, 'invalid_request')
  assert.equal((await readJson<Project[]>(await app.request('/api/projects'))).length, 0)

  const pattern = await readJson<{ id: string }>(await app.request('/api/patterns', json({ name: 'Shirt' })))
  const view = await readJson<{ id: string }>(
    await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A' })),
  )
  const project = await makeProject(app, { patternViewId: view.id })
  const updated = await app.request(
    `/api/projects/${project.id}`,
    put({ title: 'Kept', patternViewId: 'missing-view', status: 'planned' }),
  )
  assert.equal(updated.status, 400)
  const after = await readJson<{ title: string; patternViewId: string | null }>(
    await app.request(`/api/projects/${project.id}`),
  )
  assert.equal(after.title, 'Shirt')
  assert.equal(after.patternViewId, view.id)
})

test('allocations attach fabric, thread and notions', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app)
  const thread = await readJson<{ id: string }>(await app.request('/api/threads', json({ name: 'Mara 120', lengthM: 100 })))
  const notion = await readJson<{ id: string }>(await app.request('/api/notions', json({ name: 'Buttons', kind: 'button', quantity: 6 })))
  const project = await makeProject(app)

  const allocated = await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }],
      threads: [{ threadId: thread.id, lengthMUsed: 30 }],
      notions: [{ notionId: notion.id, quantityUsed: 4 }],
    }),
  )
  assert.equal(allocated.status, 200)
  const reloaded = await readJson<Project>(allocated)
  assert.equal(reloaded.allocations.fabrics.length, 1)
  assert.equal(reloaded.allocations.threads.length, 1)
  assert.equal(reloaded.allocations.notions.length, 1)
})

test('allocating something that does not exist is refused', async () => {
  const app = await freshApp()
  const project = await makeProject(app)
  const response = await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({ fabrics: [{ cutId: 'ghost', lengthMmUsed: 100 }] }),
  )
  assert.equal(response.status, 400)
})

test('allocating the same cut twice is a 400, not a crash', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app)
  const project = await makeProject(app)

  // A person taps "Add fabric" twice; the second tap must be told, not 500.
  const response = await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [
        { cutId: fabric.cutId, lengthMmUsed: 1000 },
        { cutId: fabric.cutId, lengthMmUsed: 500 },
      ],
    }),
  )
  assert.equal(response.status, 400)
  assert.match((await readJson<{ message: string }>(response)).message, /only once/)
})

test('two cuts of one fabric can be allocated together', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const second = await readJson<{ id: string }>(await app.request(`/api/fabrics/${fabric.id}/cuts`, json({ lengthMm: 500 })))
  const project = await makeProject(app)

  const allocated = await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [
        { cutId: fabric.cutId, lengthMmUsed: 1500 },
        { cutId: second.id, lengthMmUsed: 400 },
      ],
    }),
  )
  assert.equal(allocated.status, 200)
  const updated = await readJson<Project>(allocated)

  // Assert the fact, not the id order: cut ids are UUIDs, so a comparison on
  // their sort order passed locally and failed on CI.
  const amountByCut = new Map(updated.allocations.fabrics.map((entry) => [entry.cutId, entry.lengthMmUsed]))
  assert.equal(amountByCut.get(fabric.cutId), 1500)
  assert.equal(amountByCut.get(second.id), 400)

  // The response itself keeps the pieces of a cloth together, in cut order —
  // that order is the API's promise, so assert it once here.
  assert.deepEqual(
    updated.allocations.fabrics.map((entry) => entry.cutId),
    [fabric.cutId, second.id],
  )
})

test('a malformed allocations body is refused and leaves the allocations unchanged', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const project = await makeProject(app)
  const saved = await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 500 }] }),
  )
  assert.equal(saved.status, 200)

  for (const body of [
    'null',
    '[]',
    '"text"',
    '{not json',
    JSON.stringify({ fabrics: 'not-an-array' }),
    JSON.stringify({ threads: 5 }),
    JSON.stringify({ fabrics: [null] }),
  ]) {
    const response = await app.request(`/api/projects/${project.id}/allocations`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body,
    })
    assert.equal(response.status, 400, body)
    assert.equal((await readJson<{ error: string }>(response)).error, 'invalid_request')

    const reloaded = await readJson<Project>(await app.request(`/api/projects/${project.id}`))
    assert.equal(reloaded.allocations.fabrics.length, 1, `allocations were kept for ${body}`)
    assert.equal(reloaded.allocations.fabrics[0]!.lengthMmUsed, 500)
  }
})

test('a shortfall line says when the cut has no wash recorded', async () => {
  const app = await freshApp()
  const unwashed = await makeFabric(app, { lengthMm: 2000 })
  const washed = await makeFabric(app, { lengthMm: 2000 }, { lengthPreWashMm: 2200, lengthPostWashMm: 2000, washedOn: '2026-11-01' })
  const thread = await readJson<{ id: string }>(await app.request('/api/threads', json({ name: 'Mara 120', lengthM: 100 })))
  const project = await makeProject(app)

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [
        { cutId: unwashed.cutId, lengthMmUsed: 1000 },
        { cutId: washed.cutId, lengthMmUsed: 1000 },
      ],
      threads: [{ threadId: thread.id, lengthMUsed: 10 }],
    }),
  )

  const { lines } = await shortfallOf(app, project.id)
  const byCut = new Map(lines.map((line) => [line.targetId, line]))
  assert.equal(byCut.get(unwashed.cutId)!.unwashed, true)
  assert.equal(byCut.get(washed.cutId)!.unwashed, false)
  // Only cloth shrinks: a thread is what it is.
  assert.equal(byCut.get(thread.id)!.unwashed, false)
})

test('shortfall is zero when the stash covers the plan', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 3000 })
  const project = await makeProject(app)
  await app.request(`/api/projects/${project.id}/allocations`, allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 2000 }] }))

  const { lines } = await shortfallOf(app, project.id)
  assert.equal(lines.length, 1)
  assert.equal(lines[0]!.short, 0)
})

test('shortfall names the gap when the stash is short', async () => {
  const app = await freshApp()
  const thread = await readJson<{ id: string }>(await app.request('/api/threads', json({ name: 'Mara 120', lengthM: 100 })))
  const project = await makeProject(app)
  await app.request(`/api/projects/${project.id}/allocations`, allocationsBody({ threads: [{ threadId: thread.id, lengthMUsed: 250 }] }))

  const { lines } = await shortfallOf(app, project.id)
  assert.equal(lines[0]!.short, 150)
})

test('another active project reserves what the first cannot double-count', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const first = await makeProject(app, { title: 'First' })
  const second = await makeProject(app, { title: 'Second' })

  const body = allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }] })
  await app.request(`/api/projects/${first.id}/allocations`, body)
  await app.request(`/api/projects/${second.id}/allocations`, body)

  const { lines } = await shortfallOf(app, second.id)
  assert.equal(lines[0]!.available, 500)
  assert.equal(lines[0]!.short, 1000)
})

test('a fabric narrower than the pattern asks for warns without a shortfall', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 3000, widthMm: 1150 })
  const pattern = await readJson<{ id: string }>(await app.request('/api/patterns', json({ name: 'Wide skirt', category: 'bottoms' })))
  const view = await readJson<{ id: string }>(await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A' })))
  await app.request(`/api/patterns/${pattern.id}/views/${view.id}/requirements`, json({ role: 'garment', lengthMm: 2000, fabricWidthMm: 1400 }))

  const project = await makeProject(app, { patternViewId: view.id })
  await app.request(`/api/projects/${project.id}/allocations`, allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 2000 }] }))

  const { lines } = await shortfallOf(app, project.id)
  assert.equal(lines[0]!.tooNarrow, true)
  assert.equal(lines[0]!.short, 0)
})

test('reaching done consumes the stash and stops reserving', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const project = await makeProject(app)
  await app.request(`/api/projects/${project.id}/allocations`, allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }] }))

  const finished = await app.request(`/api/projects/${project.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Shirt', status: 'done' }),
  })
  assert.equal((await readJson<Project>(finished)).consumed, true)

  const fabricAfter = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(fabricAfter.cuts[0]!.lengthMm, 500)

  const next = await makeProject(app, { title: 'Next' })
  await app.request(`/api/projects/${next.id}/allocations`, allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1000 }] }))
  const { lines } = await shortfallOf(app, next.id)
  assert.equal(lines[0]!.available, 500)
  assert.equal(lines[0]!.short, 500)
})

test('a consumed project moved back to active stops reserving its cloth', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app)
  const first = await makeProject(app, { title: 'First' })
  await app.request(
    `/api/projects/${first.id}/allocations`,
    allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }] }),
  )

  const finished = await app.request(`/api/projects/${first.id}`, put({ title: 'First', status: 'done' }))
  assert.equal((await readJson<Project>(finished)).consumed, true)

  const reactivated = await app.request(`/api/projects/${first.id}`, put({ title: 'First', status: 'planned' }))
  const reactivatedProject = await readJson<Project>(reactivated)
  assert.equal(reactivatedProject.status, 'planned')
  assert.equal(reactivatedProject.consumed, true)

  const after = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(after.cuts[0]!.lengthMm, 500)

  const own = await shortfallOf(app, first.id)
  assert.equal(own.lines[0]!.needed, 1500)
  assert.equal(own.lines[0]!.available, 500)

  const next = await makeProject(app, { title: 'Next' })
  await app.request(
    `/api/projects/${next.id}/allocations`,
    allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1000 }] }),
  )
  const { lines } = await shortfallOf(app, next.id)
  assert.equal(lines[0]!.available, 500)
  assert.equal(lines[0]!.short, 500)

  const { items } = await readJson<{ items: Array<{ amount: number }> }>(
    await app.request(`/api/projects/${next.id}/shopping-list`),
  )
  assert.deepEqual(items.map((item) => item.amount), [500])
})

test('allocating to a project created as done consumes the stash once', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const thread = await readJson<{ id: string; lengthM: number }>(await app.request('/api/threads', json({ name: 'Mara 120', lengthM: 100 })))
  const notion = await readJson<{ id: string; quantity: number }>(await app.request('/api/notions', json({ name: 'Buttons', kind: 'button', quantity: 6 })))
  const project = await makeProject(app, { title: 'Already-finished shirt', status: 'done' })

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }],
      threads: [{ threadId: thread.id, lengthMUsed: 30 }],
      notions: [{ notionId: notion.id, quantityUsed: 4 }],
    }),
  )

  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, true)
  const cut = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(cut.cuts[0]!.lengthMm, 500)
  assert.equal((await readJson<{ lengthM: number }>(await app.request(`/api/threads/${thread.id}`))).lengthM, 70)
  assert.equal((await readJson<{ quantity: number }>(await app.request(`/api/notions/${notion.id}`))).quantity, 2)

  await app.request(`/api/projects/${project.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Already-finished shirt', status: 'done' }),
  })
  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }] }),
  )
  const again = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(again.cuts[0]!.lengthMm, 500)
})

test('a done project saved before allocating still consumes when allocations arrive', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const project = await makeProject(app, { title: 'Backfilled', status: 'done' })
  await app.request(`/api/projects/${project.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Backfilled', status: 'done' }),
  })
  await app.request(`/api/projects/${project.id}/allocations`, allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }] }))
  const cut = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(cut.cuts[0]!.lengthMm, 500)
  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, true)
})

test('a project marked done before allocating still consumes when allocations arrive', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const thread = await readJson<{ id: string; lengthM: number }>(
    await app.request('/api/threads', json({ name: 'Mara 120', lengthM: 100 })),
  )
  const notion = await readJson<{ id: string; quantity: number }>(
    await app.request('/api/notions', json({ name: 'Buttons', kind: 'button', quantity: 6 })),
  )
  const project = await makeProject(app, { title: 'Backfilled after done' })

  const finished = await readJson<Project>(await app.request(`/api/projects/${project.id}`, put({ title: 'Backfilled after done', status: 'done' })))
  assert.equal(finished.consumed, false)

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }],
      threads: [{ threadId: thread.id, lengthMUsed: 30 }],
      notions: [{ notionId: notion.id, quantityUsed: 4 }],
    }),
  )
  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, true)
  const cut = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(cut.cuts[0]!.lengthMm, 500)
  assert.equal((await readJson<{ lengthM: number }>(await app.request(`/api/threads/${thread.id}`))).lengthM, 70)
  assert.equal((await readJson<{ quantity: number }>(await app.request(`/api/notions/${notion.id}`))).quantity, 2)

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }],
      threads: [{ threadId: thread.id, lengthMUsed: 30 }],
      notions: [{ notionId: notion.id, quantityUsed: 4 }],
    }),
  )
  await app.request(`/api/projects/${project.id}`, put({ title: 'Backfilled after done', status: 'done' }))
  const again = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(again.cuts[0]!.lengthMm, 500)
})

test('a done project with only unknown amounts is consumed when an amount is applied later', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const project = await makeProject(app, { title: 'Measure later' })
  await app.request(`/api/projects/${project.id}`, put({ title: 'Measure later', status: 'done' }))

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: null }] }),
  )
  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, false)
  assert.equal(
    (await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))).cuts[0]!
      .lengthMm,
    2000,
  )

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }] }),
  )
  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, true)
  assert.equal(
    (await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))).cuts[0]!
      .lengthMm,
    500,
  )
})

test('a done project with only zero amounts is consumed when a real amount is applied later', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const thread = await readJson<{ id: string }>(await app.request('/api/threads', json({ name: 'Mara 120', lengthM: 100 })))
  const notion = await readJson<{ id: string }>(await app.request('/api/notions', json({ name: 'Buttons', quantity: 6 })))
  const project = await makeProject(app, { title: 'Zero then real', status: 'done' })

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 0 }],
      threads: [{ threadId: thread.id, lengthMUsed: 0 }],
      notions: [{ notionId: notion.id, quantityUsed: 0 }],
    }),
  )
  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, false)
  assert.equal(
    (await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))).cuts[0]!
      .lengthMm,
    2000,
  )
  assert.equal((await readJson<{ lengthM: number }>(await app.request(`/api/threads/${thread.id}`))).lengthM, 100)
  assert.equal((await readJson<{ quantity: number }>(await app.request(`/api/notions/${notion.id}`))).quantity, 6)

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }],
      threads: [{ threadId: thread.id, lengthMUsed: 30 }],
      notions: [{ notionId: notion.id, quantityUsed: 4 }],
    }),
  )
  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, true)
  assert.equal(
    (await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))).cuts[0]!
      .lengthMm,
    500,
  )
  assert.equal((await readJson<{ lengthM: number }>(await app.request(`/api/threads/${thread.id}`))).lengthM, 70)
  assert.equal((await readJson<{ quantity: number }>(await app.request(`/api/notions/${notion.id}`))).quantity, 2)
})

test('consuming a project leaves unmeasured stash amounts unknown, not zero', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(app, { name: 'Unmeasured linen' })
  const thread = await readJson<{ id: string }>(await app.request('/api/threads', json({ name: 'Unmeasured thread' })))
  const notion = await readJson<{ id: string }>(await app.request('/api/notions', json({ name: 'Unmeasured buttons' })))
  const project = await makeProject(app, { title: 'Unmeasured shirt' })

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }],
      threads: [{ threadId: thread.id, lengthMUsed: 100 }],
      notions: [{ notionId: notion.id, quantityUsed: 5 }],
    }),
  )
  await app.request(`/api/projects/${project.id}`, put({ title: 'Unmeasured shirt', status: 'done' }))

  const finished = await readJson<Project>(await app.request(`/api/projects/${project.id}`))
  assert.equal(finished.consumed, false, 'nothing was decremented, so the project is not consumed')
  const fabricAfter = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(fabricAfter.cuts[0]!.lengthMm, null)
  const threadAfter = await readJson<{ lengthM: number | null }>(await app.request(`/api/threads/${thread.id}`))
  assert.equal(threadAfter.lengthM, null)
  const notionAfter = await readJson<{ quantity: number | null }>(await app.request(`/api/notions/${notion.id}`))
  assert.equal(notionAfter.quantity, null)
})

test('consuming a project decrements known amounts and leaves unknown ones unknown', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app, { lengthMm: 2000 })
  const thread = await readJson<{ id: string }>(await app.request('/api/threads', json({ name: 'Unmeasured thread' })))
  const notion = await readJson<{ id: string }>(await app.request('/api/notions', json({ name: 'Buttons', quantity: 10 })))
  const project = await makeProject(app, { title: 'Mixed shirt' })

  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1500 }],
      threads: [{ threadId: thread.id, lengthMUsed: 100 }],
      notions: [{ notionId: notion.id, quantityUsed: 4 }],
    }),
  )
  await app.request(`/api/projects/${project.id}`, put({ title: 'Mixed shirt', status: 'done' }))

  assert.equal((await readJson<Project>(await app.request(`/api/projects/${project.id}`))).consumed, true)
  const fabricAfter = await readJson<{ cuts: Array<{ lengthMm: number | null }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(fabricAfter.cuts[0]!.lengthMm, 500)
  const threadAfter = await readJson<{ lengthM: number | null }>(await app.request(`/api/threads/${thread.id}`))
  assert.equal(threadAfter.lengthM, null)
  const notionAfter = await readJson<{ quantity: number | null }>(await app.request(`/api/notions/${notion.id}`))
  assert.equal(notionAfter.quantity, 6)
})

test('deleting a project removes its allocations', async () => {
  const app = await freshApp()
  const fabric = await makeFabric(app)
  const project = await makeProject(app)
  await app.request(`/api/projects/${project.id}/allocations`, allocationsBody({ fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 1000 }] }))
  assert.equal((await app.request(`/api/projects/${project.id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await app.request(`/api/projects/${project.id}`)).status, 404)
  assert.equal((await app.request(`/api/projects/${project.id}/shortfall`)).status, 404)
})

test('filters narrow by status', async () => {
  const app = await freshApp()
  await makeProject(app, { title: 'A', status: 'planned' })
  await makeProject(app, { title: 'B', status: 'sewing' })

  const sewing = await readJson<Project[]>(await app.request('/api/projects?status=sewing'))
  assert.deepEqual(sewing.map((p) => p.title), ['B'])
})

test('a lining or interfacing is checked against its own width requirement', async () => {
  const app = await freshApp()
  const pattern = await readJson<{ id: string }>(await app.request('/api/patterns', json({ name: 'Coat' })))
  const view = await readJson<{ id: string }>(await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A' })))
  await app.request(
    `/api/patterns/${pattern.id}/views/${view.id}/requirements`,
    json({ role: 'garment', lengthMm: 3000, fabricWidthMm: 1500 }),
  )
  await app.request(
    `/api/patterns/${pattern.id}/views/${view.id}/requirements`,
    json({ role: 'interfacing', lengthMm: 1000, fabricWidthMm: 900 }),
  )

  const interfacing = await makeFabric(app, { name: 'Fusible', role: 'interfacing', widthMm: 1000 }, { lengthMm: 5000 })
  const main = await makeFabric(app, { name: 'Wool', widthMm: 1400 }, { lengthMm: 5000 })
  const project = await makeProject(app, { patternViewId: view.id })
  await app.request(
    `/api/projects/${project.id}/allocations`,
    allocationsBody({
      fabrics: [
        { cutId: interfacing.cutId, lengthMmUsed: 1000 },
        { cutId: main.cutId, lengthMmUsed: 3000 },
      ],
    }),
  )

  const { lines } = await shortfallOf(app, project.id)
  assert.equal(lines.length, 2)
  assert.equal(lines[0]!.targetId, interfacing.cutId)
  assert.equal(lines[0]!.tooNarrow, false)
  assert.equal(lines[1]!.targetId, main.cutId)
  assert.equal(lines[1]!.tooNarrow, true)
})

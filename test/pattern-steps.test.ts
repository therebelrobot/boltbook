import test from 'node:test'
import assert from 'node:assert/strict'
import { freshApp, json, put, readJson, type Client } from './helpers'

interface Step {
  id: string
  patternId: string
  position: number
  title: string | null
  text: string
}

interface Pattern {
  id: string
  steps: Step[]
}

const makePattern = async (app: Client): Promise<Pattern> =>
  readJson<Pattern>(await app.request('/api/patterns', json({ name: 'Archer' })))

const addStep = (app: Client, patternId: string, body: Record<string, unknown>) =>
  app.request(`/api/patterns/${patternId}/steps`, json(body))

test('steps are added in order and read back with their titles', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)

  await addStep(app, pattern.id, { title: 'Cutting', text: 'Cut the front and back.' })
  await addStep(app, pattern.id, { title: 'Cutting', text: 'Interface the facing.' })
  const last = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'Press the seams.' }))
  assert.equal(last.position, 2)

  const reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.steps.map((step) => step.text),
    ['Cut the front and back.', 'Interface the facing.', 'Press the seams.'],
  )
  assert.equal(reloaded.steps[0]?.title, 'Cutting')
  assert.equal(reloaded.steps[2]?.title, null)
})

test('a step is edited in place', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const step = await readJson<Step>(await addStep(app, pattern.id, { title: 'Cutting', text: 'Cut it.' }))

  const updated = await readJson<Step>(
    await app.request(`/api/patterns/${pattern.id}/steps/${step.id}`, put({ title: 'Preparation', text: 'Wash and press the cloth.' })),
  )
  assert.equal(updated.id, step.id)
  assert.equal(updated.title, 'Preparation')
  assert.equal(updated.text, 'Wash and press the cloth.')
})

test('moving a step swaps it with its neighbour and renumbers', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const one = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'One' }))
  const two = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'Two' }))
  await addStep(app, pattern.id, { title: null, text: 'Three' })

  await app.request(`/api/patterns/${pattern.id}/steps/${two.id}/move`, json({ direction: 'up' }))
  let reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.steps.map((step) => step.text),
    ['Two', 'One', 'Three'],
  )
  assert.deepEqual(
    reloaded.steps.map((step) => step.position),
    [0, 1, 2],
  )

  // Moving the first up is a no-op, not an error.
  assert.equal(
    (await app.request(`/api/patterns/${pattern.id}/steps/${two.id}/move`, json({ direction: 'up' }))).status,
    200,
  )
  reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.steps.map((step) => step.text),
    ['Two', 'One', 'Three'],
  )
  assert.ok(one.id)
})

test('a step is removed, and the pattern still reads', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const one = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'One' }))
  const two = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'Two' }))

  assert.equal((await app.request(`/api/patterns/${pattern.id}/steps/${one.id}`, { method: 'DELETE' })).status, 200)
  const reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.steps.map((step) => step.id),
    [two.id],
  )
})

test('deleting a step renumbers the rest and the next step stays contiguous', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const one = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'One' }))
  const two = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'Two' }))
  const three = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'Three' }))

  assert.equal((await app.request(`/api/patterns/${pattern.id}/steps/${one.id}`, { method: 'DELETE' })).status, 200)
  let reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.steps.map((step) => step.id),
    [two.id, three.id],
  )
  assert.deepEqual(
    reloaded.steps.map((step) => step.position),
    [0, 1],
  )

  const four = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'Four' }))
  assert.equal(four.position, 2)
  reloaded = await readJson<Pattern>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    reloaded.steps.map((step) => step.text),
    ['Two', 'Three', 'Four'],
  )
  assert.deepEqual(
    reloaded.steps.map((step) => step.position),
    [0, 1, 2],
  )
})

test('an empty step is refused, and a missing pattern or step is a 404', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)

  assert.equal((await addStep(app, pattern.id, { title: null, text: '   ' })).status, 400)
  assert.equal((await addStep(app, 'ghost', { title: null, text: 'One' })).status, 404)
  assert.equal(
    (await app.request(`/api/patterns/${pattern.id}/steps/ghost`, put({ title: null, text: 'One' }))).status,
    404,
  )
})

test('deleting the pattern deletes its steps', async () => {
  const app = await freshApp()
  const pattern = await makePattern(app)
  const step = await readJson<Step>(await addStep(app, pattern.id, { title: null, text: 'One' }))

  assert.equal((await app.request(`/api/patterns/${pattern.id}`, { method: 'DELETE' })).status, 200)
  assert.equal(
    (await app.request(`/api/patterns/${pattern.id}/steps/${step.id}`, put({ title: null, text: 'One' }))).status,
    404,
  )
})

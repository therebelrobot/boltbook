import test from 'node:test'
import assert from 'node:assert/strict'
import {
  allocationAmountFromInput,
  allocationAmountPlaceholder,
  shoppingListPath,
} from '../client/projectUnits'
import { fabricWithCut, freshApp, json, put, readJson } from './helpers'

test('allocation amount inputs convert from the device unit to canonical storage', () => {
  assert.equal(allocationAmountFromInput('2800', 'fabric', 'metric'), 2800)
  assert.equal(allocationAmountFromInput('3', 'fabric', 'imperial'), 2743)
  assert.equal(allocationAmountFromInput('400', 'thread', 'metric'), 400)
  assert.equal(allocationAmountFromInput('100', 'thread', 'imperial'), 91)
  // A notion is a count, not a length: it never converts.
  assert.equal(allocationAmountFromInput('12.5', 'notion', 'metric'), 12.5)
  assert.equal(allocationAmountFromInput('12.5', 'notion', 'imperial'), 12.5)
  assert.equal(allocationAmountFromInput('  ', 'fabric', 'imperial'), null)
  assert.equal(allocationAmountFromInput('many', 'thread', 'metric'), null)
})

test('allocation amount placeholders name the device unit', () => {
  assert.equal(allocationAmountPlaceholder('fabric', 'metric'), 'mm used')
  assert.equal(allocationAmountPlaceholder('fabric', 'imperial'), 'yd used')
  assert.equal(allocationAmountPlaceholder('thread', 'metric'), 'metres used')
  assert.equal(allocationAmountPlaceholder('thread', 'imperial'), 'yards used')
  assert.equal(allocationAmountPlaceholder('notion', 'metric'), 'quantity used')
  assert.equal(allocationAmountPlaceholder('notion', 'imperial'), 'quantity used')
})

test('the shopping-list path carries the active unit and the text format', () => {
  assert.equal(shoppingListPath('p1', 'imperial'), '/api/projects/p1/shopping-list?units=imperial')
  assert.equal(
    shoppingListPath('p1', 'imperial', 'text'),
    '/api/projects/p1/shopping-list?units=imperial&format=text',
  )
  assert.equal(shoppingListPath('p1', 'metric'), '/api/projects/p1/shopping-list?units=metric')
})

test('the text shopping list follows the unit preference end to end', async () => {
  const app = await freshApp()
  const fabric = await fabricWithCut(
    app,
    { name: 'Washed linen', colour: 'oatmeal', source: 'Fabricville' },
    { lengthMm: 1000 },
  )
  const thread = await readJson<{ id: string }>(
    await app.request('/api/threads', json({ name: 'Mara 120', colour: 'ecru', lengthM: 100 })),
  )
  const notion = await readJson<{ id: string }>(
    await app.request('/api/notions', json({ name: 'Corozo buttons 15 mm', spec: '15 mm', quantity: 2, unit: 'piece' })),
  )
  const project = await readJson<{ id: string }>(
    await app.request('/api/projects', json({ title: 'Archer shirt', status: 'planned' })),
  )
  await app.request(`/api/projects/${project.id}/allocations`, {
    ...put({
      fabrics: [{ cutId: fabric.cutId, lengthMmUsed: 2800 }],
      threads: [{ threadId: thread.id, lengthMUsed: 400 }],
      notions: [{ notionId: notion.id, quantityUsed: 12 }],
    }),
  })

  const response = await app.request(`/api/projects/${project.id}/shopping-list?units=imperial&format=text`)
  assert.equal(response.status, 200)
  const text = await response.text()
  assert.match(text, /Fabric\n- Washed linen \(oatmeal\) — 1.97 yd — from Fabricville/)
  assert.match(text, /Thread\n- Mara 120 \(ecru\) — 328.08 yd\n/)
  assert.match(text, /Notions\n- Corozo buttons 15 mm \(15 mm\) — 10 piece/)
})

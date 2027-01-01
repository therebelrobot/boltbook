import test from 'node:test'
import assert from 'node:assert/strict'
import { allocationSignature } from '../client/projectRefresh'
import type { ProjectAllocations } from '../shared/model'

const base: ProjectAllocations = {
  fabrics: [{ cutId: 'cut-1', lengthMmUsed: 2000 }],
  threads: [{ threadId: 'thread-1', lengthMUsed: 100 }],
  notions: [{ notionId: 'notion-1', quantityUsed: 2 }],
}

test('an equivalent allocation state keeps the same signature across reloads', () => {
  const reloaded: ProjectAllocations = {
    fabrics: [{ cutId: 'cut-1', lengthMmUsed: 2000 }],
    threads: [{ threadId: 'thread-1', lengthMUsed: 100 }],
    notions: [{ notionId: 'notion-1', quantityUsed: 2 }],
  }
  assert.equal(allocationSignature(base), allocationSignature(reloaded))
})

test('adding, changing or removing an allocation changes the signature', () => {
  const signature = allocationSignature(base)
  const addedFabric = allocationSignature({
    ...base,
    fabrics: [...base.fabrics, { cutId: 'cut-2', lengthMmUsed: null }],
  })
  const changedFabricAmount = allocationSignature({
    ...base,
    fabrics: [{ cutId: 'cut-1', lengthMmUsed: 2500 }],
  })
  const changedThreadAmount = allocationSignature({
    ...base,
    threads: [{ threadId: 'thread-1', lengthMUsed: 400 }],
  })
  const removedNotion = allocationSignature({ ...base, notions: [] })

  for (const other of [addedFabric, changedFabricAmount, changedThreadAmount, removedNotion]) {
    assert.notEqual(other, signature)
  }
})

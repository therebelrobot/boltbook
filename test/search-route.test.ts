import test from 'node:test'
import assert from 'node:assert/strict'
import { routeForSearchHit } from '../client/searchRoute'

test('different search hit types open their own detail route with the hit id', () => {
  const expected = {
    fabric: 'fabric',
    thread: 'thread',
    notion: 'notion',
    tool: 'tool',
    pattern: 'patterns',
    project: 'projects',
  } as const

  for (const [type, name] of Object.entries(expected)) {
    const target = routeForSearchHit({ type: type as keyof typeof expected, id: 'record-123' })
    assert.deepEqual(target, { name, id: 'record-123' })
  }
})

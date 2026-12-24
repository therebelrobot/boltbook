import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStashRoute } from '../client/stashRoute'

test('an empty route has no filters', () => {
  assert.deepEqual(parseStashRoute([]), { role: null, tag: null, colour: null })
  assert.deepEqual(parseStashRoute(['all', 'all']), { role: null, tag: null, colour: null })
})

test('a role, a tag and a colour all read back', () => {
  assert.deepEqual(parseStashRoute(['lining', 'summer', '#aabbcc']), {
    role: 'lining',
    tag: 'summer',
    colour: '#aabbcc',
  })
})

test('a tag with no role still filters after the all placeholder', () => {
  assert.deepEqual(parseStashRoute(['all', 'summer']), { role: null, tag: 'summer', colour: null })
  assert.deepEqual(parseStashRoute(['all', 'summer', '#aabbcc']), {
    role: null,
    tag: 'summer',
    colour: '#aabbcc',
  })
})

test('a legacy bare-tag link still reads as that tag', () => {
  assert.deepEqual(parseStashRoute(['summer']), { role: null, tag: 'summer', colour: null })
  // A tag whose name is not a cloth role is not mistaken for one.
  assert.deepEqual(parseStashRoute(['linen']), { role: null, tag: 'linen', colour: null })
})

test('a colour filter with no role or tag keeps the all placeholders', () => {
  assert.deepEqual(parseStashRoute(['all', 'all', '#aabbcc']), {
    role: null,
    tag: null,
    colour: '#aabbcc',
  })
})

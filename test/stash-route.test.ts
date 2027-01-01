import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStashRoute, stashListQuery } from '../client/stashRoute'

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

test('only a fabric list sends the role and near-colour filters', () => {
  const filters = { role: 'lining' as const, tag: 'summer', colour: '#aabbcc' }
  assert.equal(stashListQuery('fabric', filters), 'role=lining&tag=summer&colour=%23aabbcc')
  // A thread colour filter is a free-text colour, so a fabric swatch hex kept
  // in the address must not empty the thread list; tags are shared by all kinds.
  assert.equal(stashListQuery('thread', filters), 'tag=summer')
  assert.equal(stashListQuery('notion', filters), 'tag=summer')
  assert.equal(stashListQuery('tool', filters), 'tag=summer')
})

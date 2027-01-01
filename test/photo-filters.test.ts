import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { photoFilterStyle } from '../client/components/PhotoFilters'

/**
 * White balance is stored on the photo and drawn with a filter (v2-plan §21).
 * Every place a photo is drawn must mount its filter definitions and paint the
 * image with `photoFilterStyle`; otherwise the raw bytes show through.
 */

const clientRoot = fileURLToPath(new URL('../client/', import.meta.url))

const sourceOf = (relativePath: string): string => readFileSync(path.join(clientRoot, relativePath), 'utf8')

test('a corrected photo paints its white-balance filter and a neutral one does not', () => {
  const corrected = { id: 'photo-1', whiteBalance: { red: 0.8, green: 1, blue: 1.2 } }
  assert.deepEqual(photoFilterStyle(corrected), { filter: 'url(#wb-photo-1)' })
  assert.deepEqual(photoFilterStyle({ id: 'photo-2', whiteBalance: { red: 1, green: 1, blue: 1 } }), {})
})

test('every screen that draws photos mounts their white-balance filters and paints the correction', () => {
  for (const file of readdirSync(path.join(clientRoot, 'screens'))) {
    if (!file.endsWith('.tsx')) continue
    const source = sourceOf(`screens/${file}`)
    if (!source.includes('photoUrl(')) continue

    assert.match(source, /<PhotoFilters\b/, `${file} must mount PhotoFilters`)
    for (const img of source.match(/<img\b[\s\S]*?\/>/g) ?? []) {
      if (!img.includes('photoUrl(')) continue
      assert.match(img, /photoFilterStyle\(/, `${file} draws a photo without photoFilterStyle: ${img.slice(0, 120)}`)
    }
  }
})

test('photo components paint white-balance corrections on every photo they draw', () => {
  for (const file of readdirSync(path.join(clientRoot, 'components'))) {
    if (!file.endsWith('.tsx')) continue
    const source = sourceOf(`components/${file}`)
    if (!source.includes('photoUrl(')) continue

    for (const img of source.match(/<img\b[\s\S]*?\/>/g) ?? []) {
      if (!img.includes('photoUrl(')) continue
      assert.match(img, /photoFilterStyle\(|previewStyle/, `${file} draws a photo without a correction filter: ${img.slice(0, 120)}`)
    }
  }
})

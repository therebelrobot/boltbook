import test from 'node:test'
import assert from 'node:assert/strict'
import { freshApp, json, put, readJson, type Client } from './helpers'
import { createZip, readZip } from '../server/zip'

/**
 * Merge import (v2-plan §10): the export is **added** to what is here, without
 * discarding anything. The rules, applied consistently:
 *
 * - a record with the same id is **updated by the export**;
 * - links are **unioned** — a record's tags are the union of both;
 * - a record this instance **deleted stays deleted**, and so does anything
 *   hanging off it;
 * - a failure rolls back everything.
 */

const PIXELS = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7])

const exportZip = async (app: Client): Promise<Buffer> =>
  Buffer.from(await (await app.request('/api/export')).arrayBuffer())

const restore = (app: Client, zip: Buffer, query = '?mode=replace') =>
  app.request(`/api/import${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(zip),
  })

interface MergeResult {
  ok: boolean
  mode: string
  added: number
  updated: number
  skipped: number
  photos: number
  patternFiles: number
}

test('a merge keeps both sets of records', async () => {
  const source = await freshApp()
  await source.request('/api/fabrics', json({ name: 'From the export', tags: ['exported'] }))
  const zip = await exportZip(source)

  const target = await freshApp()
  await target.request('/api/fabrics', json({ name: 'Already here', tags: ['local'] }))

  const response = await restore(target, zip, '?mode=merge')
  assert.equal(response.status, 200)
  const result = await readJson<MergeResult>(response)
  assert.equal(result.mode, 'merge')
  assert.equal(result.added, 1)

  const fabrics = await readJson<Array<{ name: string; tags: string[] }>>(await target.request('/api/fabrics'))
  assert.deepEqual(fabrics.map((fabric) => fabric.name).sort(), ['Already here', 'From the export'])
})

test('the same id is updated by the export, not duplicated', async () => {
  // One instance: the export carries the ids the instance already has, so the
  // conflict is a real one rather than a coincidence.
  const app = await freshApp()
  const created = await readJson<{ id: string }>(await app.request('/api/fabrics', json({ name: 'Linen', colour: 'oatmeal' })))
  const zip = await exportZip(app)

  // Change it here, then bring the export back.
  await app.request(`/api/fabrics/${created.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Old name', tags: [] }),
  })

  const result = await readJson<MergeResult>(await restore(app, zip, '?mode=merge'))
  assert.equal(result.updated, 1)
  assert.equal(result.added, 0)

  const fabrics = await readJson<Array<{ name: string }>>(await app.request('/api/fabrics'))
  assert.equal(fabrics.length, 1)
  assert.equal(fabrics[0]!.name, 'Linen', 'the export wins')
})

test('tags are unioned, not replaced', async () => {
  const app = await freshApp()
  const created = await readJson<{ id: string }>(await app.request('/api/fabrics', json({ name: 'Linen', tags: ['exported'] })))
  const zip = await exportZip(app)

  await app.request(`/api/fabrics/${created.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Linen', tags: ['local'] }),
  })

  await restore(app, zip, '?mode=merge')
  const fabrics = await readJson<Array<{ tags: string[] }>>(await app.request('/api/fabrics'))
  assert.deepEqual(fabrics[0]!.tags.sort(), ['exported', 'local'])
})

test('a record deleted here stays deleted, and so does its cut', async () => {
  const app = await freshApp()
  const created = await readJson<{ id: string }>(await app.request('/api/fabrics', json({ name: 'Linen' })))
  const zip = await exportZip(app)

  assert.equal((await app.request(`/api/fabrics/${created.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult>(await restore(app, zip, '?mode=merge'))
  assert.ok(result.skipped > 0, 'the merge says it skipped the deleted record')

  const fabrics = await readJson<Array<{ name: string; cuts: unknown[] }>>(await app.request('/api/fabrics'))
  assert.deepEqual(fabrics, [], 'the deleted record did not come back')
})

test('a merge does not re-link tags on records deleted here', async () => {
  const app = await freshApp()
  const tagged = async (path: string, body: Record<string, unknown>): Promise<string> =>
    (await readJson<{ id: string }>(await app.request(path, json({ ...body, tags: ['shared'] })))).id

  const ids = [
    await tagged('/api/fabrics', { name: 'Linen' }),
    await tagged('/api/patterns', { name: 'Shirt' }),
    await tagged('/api/threads', { name: 'Thread' }),
    await tagged('/api/tools', { name: 'Shears' }),
    await tagged('/api/notions', { name: 'Buttons' }),
    await tagged('/api/projects', { title: 'A project' }),
  ]
  const zip = await exportZip(app)

  for (const [path, id] of [
    ['fabrics', ids[0]],
    ['patterns', ids[1]],
    ['threads', ids[2]],
    ['tools', ids[3]],
    ['notions', ids[4]],
    ['projects', ids[5]],
  ] as const) {
    assert.equal((await app.request(`/api/${path}/${id}`, { method: 'DELETE' })).status, 200)
  }
  const before = await readJson<Array<{ name: string; usageCount: number }>>(await app.request('/api/tags'))
  assert.equal(before[0]!.usageCount, 0, 'deletion cleared every link')

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(await restore(app, zip, '?mode=merge'))
  assert.ok(result.skipped >= ids.length, 'every deleted record was skipped')
  assert.equal(result.imported.tag_link, 0, 'no links to deleted records were written')

  const after = await readJson<Array<{ name: string; usageCount: number }>>(await app.request('/api/tags'))
  assert.equal(after[0]!.usageCount, 0, 'the tag is still unused after the merge')
})

test('a photo and a pattern file travel through a merge', async () => {
  const source = await freshApp()
  const fabric = await readJson<{ id: string }>(await source.request('/api/fabrics', json({ name: 'Linen' })))
  await source.request(`/api/fabrics/${fabric.id}/photos`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: new Uint8Array(PIXELS),
  })
  const zip = await exportZip(source)

  const target = await freshApp()
  const result = await readJson<MergeResult>(await restore(target, zip, '?mode=merge'))
  assert.equal(result.photos, 1)

  const [merged] = await readJson<Array<{ id: string; photos: Array<{ id: string }> }>>(await target.request('/api/fabrics'))
  assert.equal(merged!.photos.length, 1)
  const bytes = await target.request(`/api/photos/fabric/${merged!.id}/${merged!.photos[0]!.id}`)
  assert.equal(bytes.status, 200)
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), PIXELS)
})

test('a merge does not bring back a deleted record’s swatch or the rest of the export with it', async () => {
  const source = await freshApp()
  const doomed = await readJson<{ id: string }>(await source.request('/api/fabrics', json({ name: 'Linen' })))
  await source.request(`/api/fabrics/${doomed.id}/swatches`, json({ hex: '#112233' }))
  await source.request('/api/fabrics', json({ name: 'Kept' }))
  const zip = await exportZip(source)

  assert.equal((await source.request(`/api/fabrics/${doomed.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(source, zip, '?mode=merge'),
  )
  assert.ok(result.skipped > 0, 'the deleted record and its swatch were skipped')
  assert.equal(result.imported.fabric_swatch, 0, 'no swatch was written for the deleted fabric')

  const fabrics = await readJson<Array<{ name: string }>>(await source.request('/api/fabrics'))
  assert.deepEqual(fabrics.map((fabric) => fabric.name), ['Kept'], 'the other record still merged')
  const after = readZip(Buffer.from(await (await source.request('/api/export')).arrayBuffer()))
  const document = JSON.parse(after.get('boltbook.json')!.toString('utf8')) as {
    tables: Record<string, unknown[]>
  }
  assert.equal(document.tables.fabric_swatch?.length ?? 0, 0, 'the deleted swatch did not come back')
})

test('a merge does not bring back a deleted pattern’s file', async () => {
  const source = await freshApp()
  const pattern = await readJson<{ id: string }>(await source.request('/api/patterns', json({ name: 'Shirt' })))
  await source.request(`/api/patterns/${pattern.id}/file`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]),
  })
  const zip = await exportZip(source)

  assert.equal((await source.request(`/api/patterns/${pattern.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult>(await restore(source, zip, '?mode=merge'))
  assert.ok(result.skipped > 0, 'the deleted pattern and its file were skipped')
  assert.equal(result.patternFiles, 0, 'no pattern file was written')

  const after = readZip(Buffer.from(await (await source.request('/api/export')).arrayBuffer()))
  const document = JSON.parse(after.get('boltbook.json')!.toString('utf8')) as {
    tables: Record<string, unknown[]>
  }
  assert.equal(document.tables.pattern_file?.length ?? 0, 0, 'the deleted pattern file did not come back')
})

test('a merge keeps pattern files added here after the export was taken', async () => {
  const source = await freshApp()
  const pattern = await readJson<{ id: string }>(await source.request('/api/patterns', json({ name: 'Archer' })))
  await source.request(`/api/patterns/${pattern.id}/file?filename=one.pdf`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: new Uint8Array(Buffer.from('%PDF-1.4 from the export')),
  })
  const zip = await exportZip(source)

  const target = await freshApp()
  assert.equal((await restore(target, zip, '?mode=merge')).status, 200)
  const addedBytes = Buffer.from('%PDF-1.4 added here')
  await target.request(`/api/patterns/${pattern.id}/file?filename=two.pdf`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: new Uint8Array(addedBytes),
  })

  // The same export merged again must add or update only what it contains.
  assert.equal((await restore(target, zip, '?mode=merge')).status, 200)
  assert.equal((await restore(target, zip, '?mode=merge')).status, 200)
  const after = await readJson<{ files: Array<{ id: string; filename: string }> }>(
    await target.request(`/api/patterns/${pattern.id}`),
  )
  assert.deepEqual(after.files.map((file) => file.filename), ['one.pdf', 'two.pdf'])
  const local = after.files.find((file) => file.filename === 'two.pdf')!
  const bytes = await target.request(`/api/patterns/${pattern.id}/file/${local.id}`)
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), addedBytes)
})

test('a merge replaces a file with the same id by the export, without a second row', async () => {
  const source = await freshApp()
  const pattern = await readJson<{ id: string }>(await source.request('/api/patterns', json({ name: 'Archer' })))
  await source.request(`/api/patterns/${pattern.id}/file?filename=one.pdf`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: new Uint8Array(Buffer.from('%PDF-1.4 original')),
  })
  const zip = await exportZip(source)

  const entries = readZip(zip)
  const document = JSON.parse(entries.get('boltbook.json')!.toString('utf8')) as {
    tables: Record<string, Array<{ id: string; pattern_id: string }>>
  }
  const fileId = document.tables.pattern_file![0]!.id
  const replacement = Buffer.from('%PDF-1.4 replacement')
  const rewritten = new Map(entries)
  rewritten.set(`pattern-files/${fileId}.pdf`, replacement)
  const modifiedZip = createZip([...rewritten].map(([name, data]) => ({ name, data })))

  const target = await freshApp()
  assert.equal((await restore(target, zip, '?mode=merge')).status, 200)
  assert.equal((await restore(target, modifiedZip, '?mode=merge')).status, 200)

  const after = await readJson<{ files: Array<{ id: string }> }>(await target.request(`/api/patterns/${pattern.id}`))
  assert.equal(after.files.length, 1, 'the file was updated, not duplicated')
  assert.equal(after.files[0]!.id, fileId)
  const bytes = await target.request(`/api/patterns/${pattern.id}/file/${fileId}`)
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), replacement)
})

test('a pattern file deleted here stays deleted through a merge, and a replace brings it back', async () => {
  const source = await freshApp()
  const pattern = await readJson<{ id: string }>(await source.request('/api/patterns', json({ name: 'Archer' })))
  const kept = await readJson<{ id: string }>(
    await source.request(`/api/patterns/${pattern.id}/file?filename=kept.pdf`, {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: new Uint8Array(Buffer.from('%PDF-1.4 kept')),
    }),
  )
  const removed = await readJson<{ id: string }>(
    await source.request(`/api/patterns/${pattern.id}/file?filename=removed.pdf`, {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: new Uint8Array(Buffer.from('%PDF-1.4 removed')),
    }),
  )
  const zip = await exportZip(source)

  assert.equal((await source.request(`/api/patterns/${pattern.id}/file/${removed.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(source, zip, '?mode=merge'),
  )
  assert.ok(result.skipped > 0, 'the deleted pattern file is skipped')
  assert.equal(result.imported.pattern_file, 1, 'only the file that still exists is merged')

  const afterMerge = await readJson<{ files: Array<{ id: string }> }>(await source.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(afterMerge.files.map((file) => file.id), [kept.id], 'the deleted file did not come back')

  await restore(source, zip)
  const afterReplace = await readJson<{ files: Array<{ id: string }> }>(await source.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    afterReplace.files.map((file) => file.id).sort(),
    [kept.id, removed.id].sort(),
    'a replace restore still brings the file back because it clears deletions',
  )
})

test('a merge does not resurrect a deleted record’s photo as an orphan', async () => {
  const source = await freshApp()
  const fabric = await readJson<{ id: string }>(await source.request('/api/fabrics', json({ name: 'Linen' })))
  await source.request(`/api/fabrics/${fabric.id}/photos`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: new Uint8Array(PIXELS),
  })
  const zip = await exportZip(source)

  assert.equal((await source.request(`/api/fabrics/${fabric.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(source, zip, '?mode=merge'),
  )
  assert.ok(result.skipped > 0, 'the deleted fabric and its photo were skipped')
  assert.equal(result.imported.photo, 0, 'no photo row was written')

  const after = readZip(Buffer.from(await (await source.request('/api/export')).arrayBuffer()))
  const document = JSON.parse(after.get('boltbook.json')!.toString('utf8')) as {
    tables: Record<string, unknown[]>
  }
  assert.equal(document.tables.photo?.length ?? 0, 0, 'the deleted photo did not come back as an orphan')
})

test('a merge skips an allocation to a cut of a fabric deleted here instead of failing', async () => {
  const source = await freshApp()
  const fabric = await readJson<{ id: string; cuts: Array<{ id: string }> }>(
    await source.request('/api/fabrics', json({ name: 'Linen' })),
  )
  const cutId = fabric.cuts[0]!.id
  await source.request(`/api/fabrics/${fabric.id}/cuts/${cutId}`, put({ lengthMm: 1000, originalLengthMm: 1000 }))
  const project = await readJson<{ id: string }>(await source.request('/api/projects', json({ title: 'Shirt' })))
  await source.request(`/api/projects/${project.id}/allocations`, put({
    fabrics: [{ cutId, lengthMmUsed: 500 }],
    threads: [],
    notions: [],
  }))
  await source.request('/api/fabrics', json({ name: 'Kept' }))
  const zip = await exportZip(source)

  assert.equal((await source.request(`/api/fabrics/${fabric.id}`, { method: 'DELETE' })).status, 200)

  const response = await restore(source, zip, '?mode=merge')
  assert.equal(response.status, 200, 'the merge succeeds')
  const result = await readJson<MergeResult & { imported: Record<string, number> }>(response)
  assert.ok(result.skipped > 0, 'the deleted fabric, its cut and the stale allocation were skipped')
  assert.equal(result.imported.project_cut, 0, 'the allocation to the skipped cut was not written')

  const fabrics = await readJson<Array<{ name: string }>>(await source.request('/api/fabrics'))
  assert.deepEqual(fabrics.map((item) => item.name), ['Kept'], 'the other record still merged')
  const projects = await readJson<Array<{ id: string; allocations: { fabrics: unknown[] } }>>(
    await source.request('/api/projects'),
  )
  const mergedProject = projects.find((item) => item.id === project.id)
  assert.deepEqual(mergedProject?.allocations.fabrics, [], 'the stale allocation is gone')
})

test('a merge that fails changes nothing', async () => {
  const source = await freshApp()
  await source.request('/api/fabrics', json({ name: 'Linen' }))
  const zip = await exportZip(source)

  // Rebuild the export with a view whose pattern is not in it: the foreign key
  // fails, and the whole merge must roll back.
  const entries = readZip(zip)
  const manifest = JSON.parse(entries.get('boltbook.json')!.toString('utf8')) as {
    tables: Record<string, Array<Record<string, unknown>>>
  }
  manifest.tables['pattern_view'] = [
    { id: 'v-dangling', pattern_id: 'p-missing', label: 'A', description: null, position: 0 },
  ]
  const dangling = createZip(
    [
      { name: 'boltbook.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
      ...[...entries.keys()]
        .filter((name) => name !== 'boltbook.json')
        .map((name) => ({ name, data: entries.get(name)! })),
    ],
    new Date(),
  )

  const target = await freshApp()
  await target.request('/api/fabrics', json({ name: 'Already here' }))

  const response = await restore(target, dangling, '?mode=merge')
  assert.equal(response.status, 400)
  const fabrics = await readJson<Array<{ name: string }>>(await target.request('/api/fabrics'))
  assert.deepEqual(fabrics.map((fabric) => fabric.name), ['Already here'], 'nothing was written')
})

test('a replace still replaces everything, and clears the deletions', async () => {
  const source = await freshApp()
  await source.request('/api/fabrics', json({ name: 'From the export' }))
  const zip = await exportZip(source)

  const target = await freshApp()
  await target.request('/api/fabrics', json({ name: 'Already here' }))
  const doomed = await readJson<{ id: string }>(await target.request('/api/fabrics', json({ name: 'Doomed' })))
  await target.request(`/api/fabrics/${doomed.id}`, { method: 'DELETE' })

  const result = await readJson<MergeResult>(await restore(target, zip))
  assert.equal(result.mode, 'replace')
  const fabrics = await readJson<Array<{ name: string }>>(await target.request('/api/fabrics'))
  assert.deepEqual(fabrics.map((fabric) => fabric.name), ['From the export'])
})

test('a cut deleted here stays deleted through a merge, and so does its allocation', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string; cuts: Array<{ id: string }> }>(
    await app.request('/api/fabrics', json({ name: 'Cotton' })),
  )
  const second = await readJson<{ id: string }>(
    await app.request(`/api/fabrics/${fabric.id}/cuts`, json({ lengthMm: 2000 })),
  )
  const project = await readJson<{ id: string }>(await app.request('/api/projects', json({ title: 'Shirt' })))
  await app.request(`/api/projects/${project.id}/allocations`, put({ fabrics: [{ cutId: second.id, lengthMmUsed: 500 }] }))
  const zip = await exportZip(app)

  assert.equal((await app.request(`/api/fabrics/${fabric.id}/cuts/${second.id}`, { method: 'DELETE' })).status, 200)
  const before = await readJson<{ allocations: { fabrics: unknown[] } }>(await app.request(`/api/projects/${project.id}`))
  assert.deepEqual(before.allocations.fabrics, [])

  const result = await readJson<MergeResult>(await restore(app, zip, '?mode=merge'))
  assert.ok(result.skipped >= 2, 'the cut and its allocation are both counted as skipped')

  const afterFabric = await readJson<{ cuts: Array<{ id: string }> }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(afterFabric.cuts.map((cut) => cut.id), [fabric.cuts[0]!.id], 'the deleted cut did not come back')
  const afterProject = await readJson<{ allocations: { fabrics: unknown[] } }>(await app.request(`/api/projects/${project.id}`))
  assert.deepEqual(afterProject.allocations.fabrics, [], 'the allocation did not come back')
})

test('a replace restore brings back a cut deleted here', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string; cuts: Array<{ id: string }> }>(
    await app.request('/api/fabrics', json({ name: 'Cotton' })),
  )
  const second = await readJson<{ id: string }>(
    await app.request(`/api/fabrics/${fabric.id}/cuts`, json({ lengthMm: 2000 })),
  )
  const zip = await exportZip(app)
  assert.equal((await app.request(`/api/fabrics/${fabric.id}/cuts/${second.id}`, { method: 'DELETE' })).status, 200)
  await restore(app, zip, '?mode=merge')
  const skipped = await readJson<{ cuts: unknown[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(skipped.cuts.length, 1)

  await restore(app, zip)
  const restored = await readJson<{ cuts: unknown[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(restored.cuts.length, 2, 'a replace clears the cut tombstone')
})

test('a cut that was not deleted here is still updated by the merge', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string; cuts: Array<{ id: string; lengthMm: number | null }> }>(
    await app.request('/api/fabrics', json({ name: 'Cotton' })),
  )
  const cutId = fabric.cuts[0]!.id
  const zip = await exportZip(app)
  await app.request(`/api/fabrics/${fabric.id}/cuts/${cutId}`, put({ lengthMm: 1234 }))
  await restore(app, zip, '?mode=merge')
  const after = await readJson<{ cuts: Array<{ id: string; lengthMm: number | null }> }>(
    await app.request(`/api/fabrics/${fabric.id}`),
  )
  assert.equal(after.cuts.length, 1)
  assert.equal(after.cuts[0]!.lengthMm, null, 'the export still wins for a cut that was not deleted')
})

test('a mode must be asked for by name', async () => {
  const source = await freshApp()
  const zip = await exportZip(source)
  const target = await freshApp()

  // No mode at all: refused, so a stray POST cannot wipe or merge anything.
  assert.equal((await restore(target, zip, '')).status, 400)
  assert.equal((await restore(target, zip, '?mode=nonsense')).status, 400)
  assert.deepEqual(await readJson<unknown[]>(await target.request('/api/fabrics')), [])
})

test('child rows deleted here stay deleted through a merge: swatch, photo, requirement and step', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string }>(await app.request('/api/fabrics', json({ name: 'Linen' })))
  const swatch = await readJson<{ id: string }>(
    await app.request(`/api/fabrics/${fabric.id}/swatches`, json({ hex: '#112233' })),
  )
  const photo = await readJson<{ id: string }>(
    await app.request(`/api/fabrics/${fabric.id}/photos`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array(PIXELS),
    }),
  )
  const pattern = await readJson<{ id: string }>(await app.request('/api/patterns', json({ name: 'Shirt' })))
  const view = await readJson<{ id: string }>(
    await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A', description: null })),
  )
  const requirement = await readJson<{ id: string }>(
    await app.request(
      `/api/patterns/${pattern.id}/views/${view.id}/requirements`,
      json({ role: 'garment', lengthMm: 2000, fabricWidthMm: 1400, note: null }),
    ),
  )
  const step = await readJson<{ id: string }>(
    await app.request(`/api/patterns/${pattern.id}/steps`, json({ title: null, text: 'Cut the pieces' })),
  )
  const zip = await exportZip(app)

  assert.equal((await app.request(`/api/fabrics/${fabric.id}/swatches/${swatch.id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`, { method: 'DELETE' })).status, 200)
  assert.equal(
    (await app.request(`/api/patterns/${pattern.id}/views/${view.id}/requirements/${requirement.id}`, { method: 'DELETE' })).status,
    200,
  )
  assert.equal((await app.request(`/api/patterns/${pattern.id}/steps/${step.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(app, zip, '?mode=merge'),
  )
  assert.ok(result.skipped >= 4, 'the four deleted child rows are reported as skipped')
  assert.equal(result.imported.fabric_swatch, 0)
  assert.equal(result.imported.photo, 0)
  assert.equal(result.imported.pattern_requirement, 0)
  assert.equal(result.imported.pattern_step, 0)

  const afterFabric = await readJson<{ swatches: unknown[]; photos: unknown[] }>(
    await app.request(`/api/fabrics/${fabric.id}`),
  )
  assert.deepEqual(afterFabric.swatches, [], 'the deleted swatch did not come back')
  assert.deepEqual(afterFabric.photos, [], 'the deleted photo did not come back')
  const afterPattern = await readJson<{ steps: unknown[]; views: Array<{ requirements: unknown[] }> }>(
    await app.request(`/api/patterns/${pattern.id}`),
  )
  assert.deepEqual(afterPattern.steps, [], 'the deleted step did not come back')
  assert.deepEqual(afterPattern.views[0]!.requirements, [], 'the deleted requirement did not come back')

  await restore(app, zip)
  const restoredFabric = await readJson<{ swatches: unknown[]; photos: unknown[] }>(
    await app.request(`/api/fabrics/${fabric.id}`),
  )
  assert.equal(restoredFabric.swatches.length, 1)
  assert.equal(restoredFabric.photos.length, 1)
  const restoredPattern = await readJson<{ steps: unknown[]; views: Array<{ requirements: unknown[] }> }>(
    await app.request(`/api/patterns/${pattern.id}`),
  )
  assert.equal(restoredPattern.steps.length, 1)
  assert.equal(restoredPattern.views[0]!.requirements.length, 1, 'a replace restore clears the child tombstones')
})

test('a deleted pattern view stays deleted through a merge, along with its requirements', async () => {
  const app = await freshApp()
  const pattern = await readJson<{ id: string }>(await app.request('/api/patterns', json({ name: 'Shirt' })))
  const doomed = await readJson<{ id: string }>(
    await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A', description: null })),
  )
  await app.request(
    `/api/patterns/${pattern.id}/views/${doomed.id}/requirements`,
    json({ role: 'garment', lengthMm: 2000, fabricWidthMm: 1400, note: null }),
  )
  const kept = await readJson<{ id: string }>(
    await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'B', description: null })),
  )
  await app.request(
    `/api/patterns/${pattern.id}/views/${kept.id}/requirements`,
    json({ role: 'lining', lengthMm: 1000, fabricWidthMm: 1400, note: null }),
  )
  const zip = await exportZip(app)

  assert.equal((await app.request(`/api/patterns/${pattern.id}/views/${doomed.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(app, zip, '?mode=merge'),
  )
  assert.ok(result.skipped >= 2, 'the deleted view and its requirement are skipped')
  assert.equal(result.imported.pattern_view, 1, 'only the kept view is written')
  assert.equal(result.imported.pattern_requirement, 1, 'only the kept view’s requirement is written')

  const afterMerge = await readJson<{ views: Array<{ id: string; requirements: unknown[] }> }>(
    await app.request(`/api/patterns/${pattern.id}`),
  )
  assert.deepEqual(afterMerge.views.map((view) => view.id), [kept.id], 'the deleted view did not come back')
  assert.equal(afterMerge.views[0]!.requirements.length, 1, 'the kept view keeps its own requirement')

  await restore(app, zip)
  const afterReplace = await readJson<{ views: Array<{ id: string }> }>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(
    afterReplace.views.map((view) => view.id).sort(),
    [doomed.id, kept.id].sort(),
    'a replace restore brings the deleted view back',
  )
})

test('a merge updates a project whose pattern view was deleted here, clearing the reference', async () => {
  const app = await freshApp()
  const pattern = await readJson<{ id: string }>(await app.request('/api/patterns', json({ name: 'Shirt' })))
  const view = await readJson<{ id: string }>(
    await app.request(`/api/patterns/${pattern.id}/views`, json({ label: 'A', description: null })),
  )
  const project = await readJson<{ id: string }>(
    await app.request('/api/projects', json({ title: 'From the export', patternViewId: view.id })),
  )
  const zip = await exportZip(app)

  assert.equal((await app.request(`/api/patterns/${pattern.id}/views/${view.id}`, { method: 'DELETE' })).status, 200)
  await app.request(
    `/api/projects/${project.id}`,
    put({ title: 'Local edit', patternViewId: null, status: 'sewing' }),
  )
  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(app, zip, '?mode=merge'),
  )
  assert.equal(result.imported.project, 1)
  const after = await readJson<{ title: string; status: string; patternViewId: string | null }>(
    await app.request(`/api/projects/${project.id}`),
  )
  assert.equal(after.title, 'From the export', 'the export still wins for the surviving project')
  assert.equal(after.status, 'planned')
  assert.equal(after.patternViewId, null, 'the deleted view is not referenced again')
  const patternAfter = await readJson<{ views: unknown[] }>(await app.request(`/api/patterns/${pattern.id}`))
  assert.deepEqual(patternAfter.views, [], 'the deleted view did not come back')
})

test('a merge updates a swatch whose source photo was deleted here, clearing the reference', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string }>(await app.request('/api/fabrics', json({ name: 'Linen' })))
  const photo = await readJson<{ id: string }>(
    await app.request(`/api/fabrics/${fabric.id}/photos`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array(PIXELS),
    }),
  )
  const swatch = await readJson<{ id: string }>(
    await app.request(
      `/api/fabrics/${fabric.id}/swatches`,
      json({ hex: '#112233', name: 'Forest', sourcePhotoId: photo.id }),
    ),
  )
  const zip = await exportZip(app)

  assert.equal((await app.request(`/api/photos/fabric/${fabric.id}/${photo.id}`, { method: 'DELETE' })).status, 200)
  await app.request(`/api/fabrics/${fabric.id}/swatches/${swatch.id}`, put({ name: 'Local edit' }))

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(app, zip, '?mode=merge'),
  )
  assert.equal(result.imported.fabric_swatch, 1)
  assert.equal(result.imported.photo, 0)
  const after = await readJson<{
    swatches: Array<{ id: string; name: string | null; sourcePhotoId: string | null }>
    photos: unknown[]
  }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.equal(after.photos.length, 0, 'the deleted photo did not come back')
  assert.equal(after.swatches.length, 1)
  assert.equal(after.swatches[0]!.name, 'Forest', 'the export still wins for the surviving swatch')
  assert.equal(after.swatches[0]!.sourcePhotoId, null, 'the deleted photo is not referenced again')
})

test('a tag deleted here stays deleted through a merge, and a replace brings it back', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string; tags: string[] }>(
    await app.request('/api/fabrics', json({ name: 'Linen', tags: ['linen', 'summer'] })),
  )
  const zip = await exportZip(app)

  const tags = await readJson<Array<{ id: string; name: string }>>(await app.request('/api/tags'))
  const linen = tags.find((tag) => tag.name === 'linen')!
  assert.equal((await app.request(`/api/tags/${linen.id}`, { method: 'DELETE' })).status, 200)

  const result = await readJson<MergeResult & { imported: Record<string, number> }>(
    await restore(app, zip, '?mode=merge'),
  )
  assert.ok(result.skipped >= 1, 'the deleted tag is skipped')
  assert.equal(result.imported.tag_link, 1, 'only the link to the surviving tag is written')

  const afterMerge = await readJson<Array<{ name: string; usageCount: number }>>(await app.request('/api/tags'))
  assert.deepEqual(afterMerge.map((tag) => tag.name), ['summer'])
  const fabricAfterMerge = await readJson<{ tags: string[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(fabricAfterMerge.tags, ['summer'], 'the deleted tag is not re-linked')

  await restore(app, zip)
  const afterReplace = await readJson<Array<{ name: string }>>(await app.request('/api/tags'))
  assert.deepEqual(afterReplace.map((tag) => tag.name).sort(), ['linen', 'summer'], 'a replace clears the tag tombstone')
  const fabricAfterReplace = await readJson<{ tags: string[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(fabricAfterReplace.tags.sort(), ['linen', 'summer'])
})

test('a tag merged away here stays gone through a merge', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string }>(
    await app.request('/api/fabrics', json({ name: 'Linen', tags: ['linnen', 'linen'] })),
  )
  const zip = await exportZip(app)

  const tags = await readJson<Array<{ id: string; name: string }>>(await app.request('/api/tags'))
  const source = tags.find((tag) => tag.name === 'linnen')!
  const target = tags.find((tag) => tag.name === 'linen')!
  assert.equal((await app.request(`/api/tags/${source.id}/merge`, json({ into: target.id }))).status, 200)

  const result = await readJson<MergeResult>(await restore(app, zip, '?mode=merge'))
  assert.ok(result.skipped >= 1, 'the retired source tag is skipped')

  const afterMerge = await readJson<Array<{ name: string; usageCount: number }>>(await app.request('/api/tags'))
  assert.deepEqual(afterMerge.map((tag) => tag.name), ['linen'])
  assert.equal(afterMerge[0]!.usageCount, 1, 'the fabric is not linked back to the retired tag')
  const fabricAfterMerge = await readJson<{ tags: string[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(fabricAfterMerge.tags, ['linen'])
})

test('a deleted tag re-created locally by name still receives an export’s links', async () => {
  const app = await freshApp()
  const fabric = await readJson<{ id: string }>(
    await app.request('/api/fabrics', json({ name: 'Linen', tags: ['linen'] })),
  )
  const zip = await exportZip(app)

  const [tag] = await readJson<Array<{ id: string }>>(await app.request('/api/tags'))
  assert.equal((await app.request(`/api/tags/${tag!.id}`, { method: 'DELETE' })).status, 200)
  await app.request('/api/fabrics', json({ name: 'Cotton', tags: ['linen'] }))

  const result = await readJson<MergeResult>(await restore(app, zip, '?mode=merge'))
  assert.equal(result.skipped, 0, 'the local tag with that name is matched, not skipped')

  const afterMerge = await readJson<Array<{ name: string; usageCount: number }>>(await app.request('/api/tags'))
  assert.equal(afterMerge.length, 1)
  assert.equal(afterMerge[0]!.name, 'linen')
  assert.equal(afterMerge[0]!.usageCount, 2, 'both fabrics share the re-created tag')
  const fabricAfterMerge = await readJson<{ tags: string[] }>(await app.request(`/api/fabrics/${fabric.id}`))
  assert.deepEqual(fabricAfterMerge.tags, ['linen'])
})

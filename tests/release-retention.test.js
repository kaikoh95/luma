import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {retire} from '../scripts/release-retention.js'

function archive() {
  const removed = [], data = new Map()
  const release = id => ({
    id, tag_name: 'v1.0.' + id, published_at: new Date(id * 1000).toISOString(),
    draft: false, prerelease: false, assets: []
  })
  const rows = [release(1), release(2), release(3)]
  const latest = rows[2]
  let serial = 0
  const add = (row, name, bytes = Buffer.from(name)) => {
    const id = ++serial
    const hash = createHash('sha256').update(bytes).digest('hex')
    row.assets.push({id, name, state: 'uploaded', size: bytes.length, digest: 'sha256:' + hash})
    data.set(id, bytes)
    return hash + '  ' + name + '\n'
  }
  add(rows[0], 'Luma-macOS-arm64.zip')
  add(rows[1], 'Luma-Extras-SHA256SUMS')
  const main = ['Luma-Windows-x64.zip', 'Luma-macOS-arm64.zip', 'Luma-Linux-x64.tar.gz', 'Luma-Linux-arm64.tar.gz']
  const extras = ['Luma-macOS-arm64.dmg', 'Luma-App-Icons.zip']
  add(latest, 'SHA256SUMS', Buffer.from(main.map(name => add(latest, name)).join('')))
  add(latest, 'Luma-Extras-SHA256SUMS', Buffer.from(extras.map(name => add(latest, name)).join('')))
  const api = {
    latest: () => structuredClone(latest),
    releases: () => structuredClone(rows),
    download: id => data.get(id),
    removeAsset(id) {
      removed.push(id)
      for (const row of rows) row.assets = row.assets.filter(asset => asset.id !== id)
    }
  }
  return {api, removed, latest, rows}
}

test('retention previews by default and safely retries partial cleanup', async () => {
  const {api, removed, latest, rows} = archive()
  const original = structuredClone(latest)
  await retire(api)
  assert.deepEqual(removed, [])
  const options = {apply: true, publishedId: '3'}
  await assert.rejects(retire({...api, removeAsset(id) {
    if (id === 2) throw new Error('interrupted')
    api.removeAsset(id)
  }}, options), /interrupted/)
  await retire(api, options)
  await retire(api, options)
  assert.deepEqual(removed, [1, 2])
  assert.deepEqual(latest, original)
  assert.equal(rows.length, 3)
})

test('never deletes on stale events, missing downloads, unknown uploads or checksum errors', async () => {
  for (const corrupt of [
    ({latest}) => latest.assets.pop(),
    ({latest}) => { latest.assets[0].digest = 'sha256:' + 'a'.repeat(64) },
    ({latest}) => { latest.assets.at(-1).digest = 'sha256:' + 'b'.repeat(64) },
    ({latest}) => { latest.assets[0].state = 'starter' },
    ({latest}) => { latest.id++ },
    ({rows}) => { rows[1].assets[0].name = 'unexpected.txt' },
    ({rows, latest}) => { rows[1].assets[0].id = latest.assets[0].id }
  ]) {
    const fixture = archive()
    corrupt(fixture)
    await assert.rejects(retire(fixture.api, {apply: true, publishedId: '3'}))
    assert.deepEqual(fixture.removed, [])
  }
})

test('protect drafts, prereleases, immutable releases and newer or simultaneous uploads', async () => {
  for (const prop of [{draft:true}, {prerelease:true}, {immutable:true}, {tag_name:'nightly'},
    {published_at:new Date(3000).toISOString()}, {published_at:new Date(4000).toISOString()}]) {
    const {api, rows, removed} = archive()
    Object.assign(rows[0], prop)
    await retire(api, {apply:true})
    assert.deepEqual(removed, [2])
  }
})

test('stop immediately if the protected release changes mid-run', async () => {
  const {api, latest, removed} = archive()
  await assert.rejects(retire({...api, removeAsset(id) {
    api.removeAsset(id)
    latest.assets[0].id++
  }}, {apply:true}), /Latest release changed/)
  assert.deepEqual(removed, [1])
})

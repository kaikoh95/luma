import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'

const manifests = {
  SHA256SUMS: ['Luma-Linux-arm64.tar.gz', 'Luma-Linux-x64.tar.gz', 'Luma-Windows-x64.zip', 'Luma-macOS-arm64.zip'],
  'Luma-Extras-SHA256SUMS': ['Luma-App-Icons.zip', 'Luma-macOS-arm64.dmg']
}
const expected = [...Object.keys(manifests), ...Object.values(manifests).flat()].sort()
const stable = r => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name) &&
  Number.isSafeInteger(r.id) && r.id > 0 && Number.isFinite(Date.parse(r.published_at))

// Counters and URLs can change during a run. Asset IDs and hashes cannot.
function signature(release) {
  assert(stable(release), 'Expected a published desktop release')
  const {id, tag_name, published_at, assets} = release
  assert.deepEqual(assets.map(a => a.name).sort(), expected, 'Incomplete latest release')
  for (const a of assets) {
    assert(Number.isSafeInteger(a.id) && a.id > 0 && a.state === 'uploaded' &&
      a.size > 0 && /^sha256:[0-9a-f]{64}$/.test(a.digest), 'Invalid latest asset')
  }
  return {id, tag_name, published_at, files: Object.fromEntries(assets.map(a => [a.name, [a.id, a.size, a.digest]]))}
}

export async function retire(api, {publishedId, apply = false} = {}) {
  const latest = api.latest()
  const protectedSet = signature(latest)
  if (publishedId) assert.equal(String(latest.id), String(publishedId), 'Published release is not latest')
  for (const [name, files] of Object.entries(manifests)) {
    const [id, size, digest] = protectedSet.files[name]
    const bytes = api.download(id)
    assert.equal(bytes.length, size)
    assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), digest)
    const remaining = new Set(files)
    for (const line of bytes.toString('utf8').trimEnd().split(/\r?\n/)) {
      const [hash, file, ...extra] = line.split(/\s+/)
      assert(!extra.length && remaining.delete(file), 'Unexpected checksum entry')
      assert.equal('sha256:' + hash, protectedSet.files[file][2], 'Download checksum mismatch')
    }
    assert.equal(remaining.size, 0, 'Missing checksum')
  }

  const releases = api.releases()
  const keep = new Set(latest.assets.map(a => a.id))
  assert.deepEqual(signature(releases.find(r => r.id === latest.id)), protectedSet)
  const older = releases.filter(r => stable(r) && !r.immutable && r.id !== latest.id &&
    Date.parse(r.published_at) < Date.parse(latest.published_at))
  const targets = older.flatMap(r => r.assets)
  for (const asset of targets) {
    assert(Number.isSafeInteger(asset.id) && asset.id > 0 && !keep.has(asset.id))
    assert(asset.state === 'uploaded' && (expected.includes(asset.name) || asset.name === 'Luma-AI-prompt.txt'),
      'Unrecognized upload in an older release')
  }
  console.log(`Verified ${latest.tag_name}. ${apply ? 'Retiring' : 'Would retire'} ${targets.length} older uploads.`)
  if (!apply || !targets.length) return
  for (const asset of targets) {
    assert.deepEqual(signature(api.latest()), protectedSet, 'Latest release changed during cleanup')
    await api.removeAsset(asset.id)
  }
  const after = api.releases()
  assert.deepEqual(signature(api.latest()), protectedSet)
  for (const r of older.filter(r => r.assets.length)) {
    assert.equal(after.find(item => item.id === r.id)?.assets.length, 0, 'Older uploads still present')
  }
  console.log(`Removed ${targets.length} files (${targets.reduce((sum, a) => sum + a.size, 0)} bytes).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv[2] === '--apply'
  const repository = process.env.GITHUB_REPOSITORY || execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], {encoding:'utf8'}).trim()
  assert.match(repository, /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/)
  if (apply) {
    assert.equal(process.env.GITHUB_ACTIONS, 'true')
    assert(process.env.GITHUB_REPOSITORY && (repository === 'kaikoh95/luma' || process.env.LUMA_RETIRE_OLD_DOWNLOADS === 'true'))
    if (process.env.GITHUB_EVENT_NAME === 'release') assert(process.env.PUBLISHED_ID)
    else assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  }
  const gh = (path, ...args) => execFileSync('gh',
    ['api', 'repos/' + repository + '/releases' + path, ...args], {maxBuffer: 32 * 1024 * 1024, timeout: 60000})
  await retire({
    latest: () => JSON.parse(gh('/latest')),
    releases: () => JSON.parse(gh('?per_page=100', '--paginate', '--slurp')).flat(),
    download: id => gh('/assets/' + id, '-H', 'Accept: application/octet-stream'),
    removeAsset: async id => {
      gh('/assets/' + id, '--method', 'DELETE')
      await delay(1100)
    }
  }, {publishedId: process.env.PUBLISHED_ID, apply})
}

// The release has one version and one Node floor. These tests read the markers as text and print no source:
// a failure names the file and the number found.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

const text = name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8')
const json = name => JSON.parse(text(name))
/** Every first group of pattern in the file, and at least one. */
function found(name, pattern) {
  const values = [...text(name).matchAll(pattern)].map(match => match[1])
  assert.notEqual(values.length, 0, name + ' has no marker')
  return values
}

const manifest = json('package.json')

test('every version marker has the one number of package.json', () => {
  const markers = {
    'package-lock.json': [json('package-lock.json').version, json('package-lock.json').packages[''].version],
    'site/package.json': [json('site/package.json').version],
    'site/package-lock.json': [
      json('site/package-lock.json').version,
      json('site/package-lock.json').packages[''].version
    ],
    'web/release.js': found('web/release.js', /^export const releaseTag='v([^']+)'$/gm),
    'mac/Launcher/Info.plist': found(
      'mac/Launcher/Info.plist',
      /<key>CFBundleShortVersionString<\/key><string>([^<]+)</g
    ),
    'windows/Luma.Windows.csproj': found('windows/Luma.Windows.csproj', /<Version>([^<]+)</g),
    'android/AndroidManifest.xml': found('android/AndroidManifest.xml', /android:versionName="([^"]+)"/g),
    'ios/Luma.xcodeproj/project.pbxproj': found('ios/Luma.xcodeproj/project.pbxproj', /MARKETING_VERSION = ([^;]+);/g),
    'ios/README.md': found('ios/README.md', /widget version \*\*([^*]+)\*\*/g)
  }
  assert.equal(manifest.version, '1.0.0')
  for (const [name, values] of Object.entries(markers)) {
    for (const value of values) assert.equal(value, manifest.version, name)
  }
})

test('the Node floor of package.json, mac/build.sh and the package script is one number, and the pinned Node is not below it', () => {
  const floor = Number(/^>=(\d+)$/.exec(manifest.engines.node)?.[1])
  assert.equal(floor, 26, 'package.json')
  assert.equal(json('package-lock.json').packages[''].engines.node, manifest.engines.node, 'package-lock.json')
  assert.deepEqual(
    found('mac/build.sh', /process\.versions\.node\.split\("\."\)\[0\]\)>=(\d+) /g),
    [String(floor)],
    'mac/build.sh'
  )
  assert.deepEqual(found('mac/build.sh', /version (\d+) or newer/g), [String(floor)], 'mac/build.sh')
  assert.deepEqual(
    found('scripts/package-coordinator.md', /Node (\d+) or newer/g),
    [String(floor)],
    'scripts/package-coordinator.md'
  )
  const [pinned] = found('scripts/package-coordinator.py', /^NODE = "v(\d+)\.\d+\.\d+"$/gm)
  assert.ok(Number(pinned) >= floor, 'scripts/package-coordinator.py pins Node ' + pinned)
})

test('each start line in the package script has --no-maglev-osr and --disable-sigusr1', () => {
  for (const line of found('scripts/package-coordinator.py', /^(.*hub\/server\.js --open.*)$/gm)) {
    assert.match(line, / --no-maglev-osr /)
    assert.match(line, / --disable-sigusr1 /)
  }
})

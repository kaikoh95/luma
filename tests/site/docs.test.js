import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {dirname, join, normalize} from 'node:path'
import {gates} from '../../hub/connector-gates.js'
import {results} from '../../hub/connector-gate-results.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = file => readFileSync(join(root, file), 'utf8')
const there = file => existsSync(join(root, file))
// All product text, to tell whether a setting that a guide names is read anywhere.
const product = () =>
  ['.github', 'beam', 'hub', 'mac', 'scripts', 'site', 'web', 'windows', 'android', 'ios']
    .flatMap(folder =>
      readdirSync(join(root, folder), {recursive: true, withFileTypes: true})
        .filter(entry => entry.isFile() && /\.(js|py|sh|cs|swift|kt|yml)$/.test(entry.name))
        .map(entry => join(entry.parentPath, entry.name))
        .filter(file => !/node_modules|\/build\/|\.venv/.test(file))
    )
    .map(file => readFileSync(file, 'utf8'))
    .join('\n')

// The guides this build keeps true. docs/verification.md is a record and not a guide.
const guides = [
  'README.md',
  'mac/README.md',
  'windows/README.md',
  'scripts/build-release.md',
  ...readdirSync(join(root, 'docs'))
    .filter(name => name.endsWith('.md') && name !== 'verification.md')
    .map(name => 'docs/' + name)
]

// What later pieces of this build delete: no guide may name them.
const goes = [
  'web/agent.js',
  'web/agent-routing.js',
  'web/agent-routing.css',
  'web/model-settings.js',
  'web/schedules.js',
  'web/chat-history.js',
  'web/run-stream.js',
  'web/workspace-clips.js',
  'web/workspace-clips.css',
  'web/universe-forms.js',
  'site/public/workspace-agent.js',
  'site/public/workspace-agent-settings.js',
  'site/public/workspace-automations.js',
  'site/public/workspace-organizer.js',
  'site/public/workspace-progress.js',
  'hub/note-files.js',
  'hub/remote-clips.js',
  'hub/metrics.js',
  'hub/agent-live.js',
  'hub/live-browser.js',
  'hub/browser-controls.js',
  'hub/reader-tabs.js',
  'hub/agent-public-page.js'
]

// Folders of this repository: a path in a guide that starts with one is a file of it.
const folders = 'android|beam|brand|docs|hub|ios|mac|scripts|site|supabase|tests|types|web|windows'
const paths = new RegExp(`(?<![\\w./~-])((?:${folders})/[\\w./-]+\\.\\w+)`, 'g')
// Built or downloaded by a step the guide gives, so they are not in a checkout.
const made = /^(mac\/bin|mac\/build|windows\/build|site\/build|site\/supabase\.json|site\/public\/auth-client\.js)/

test('every file, page, script, command and setting that a guide names exists', () => {
  const scripts = {...JSON.parse(read('package.json')).scripts}
  const site = {...JSON.parse(read('site/package.json')).scripts}
  const settings = product()
  const missing = []
  for (const guide of guides) {
    const text = read(guide)
    const miss = what => missing.push(`${guide}: ${what}`)
    for (const [, target] of text.matchAll(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g)) {
      const file = normalize(join(dirname(guide), target.split('#')[0]))
      if (!there(file)) miss(`link ${target}`)
    }
    for (const [, file] of text.matchAll(paths)) if (!made.test(file) && !there(file) && !there(join(dirname(guide), file))) miss(file)
    for (const file of goes) if (text.includes(file)) miss(`goes: ${file}`)
    for (const [, before, after, name] of text.matchAll(
      /npm (--prefix site )?run (--prefix site )?(\w[\w:-]*)/g
    ))
      if (!(before || after ? site : scripts)[name]) miss(`npm run ${name}`)
    for (const [name] of text.matchAll(/\bLUMA_[A-Z0-9_]*[A-Z0-9]\b/g))
      if (!settings.includes(name)) miss(name)
    // A page of the portal: a file the portal has, or a path its server names.
    for (const [, page] of text.matchAll(/https:\/\/luma\.kaikoh\.io\/([\w.-]*)/g)) {
      const path = page.replace(/\.$/, '')
      if (path && !there('site/public/' + path) && !there(`site/public/${path}.html`)) {
        if (!read('site/server.js').includes('/' + path)) miss(`page /${path}`)
      }
    }
  }
  assert.deepEqual(missing, [])
})

test('docs/connector.md points to the table of gates and repeats no result', () => {
  const text = read('docs/connector.md')
  assert.ok(text.includes('hub/connector-gate-results.js'))
  assert.ok(text.includes('hub/connector-gates.js'))
  assert.ok(statSync(join(root, 'hub/connector-gate-results.js')).isFile())
  // The table as it stands: no gate is named beside a result word, so a new run of a gate
  // never makes the guide false.
  const words = new Set(Object.values(results).flatMap(system => Object.values(system)))
  for (const line of text.split('\n'))
    for (const name of Object.keys(gates))
      for (const {result} of words)
        assert.ok(!(line.includes(name) && line.includes(result)), `${name} with ${result}`)
})

test('configure-portal.js still finds its texts in README.md and the guides', () => {
  const code = read('scripts/configure-portal.js')
  const list = name =>
    code
      .match(new RegExp(`const ${name}=\\[([\\s\\S]*?)\\]`))[1]
      .match(/'[^']+'/g)
      .map(item => item.slice(1, -1))
      .filter(file => file.endsWith('.md'))
  for (const file of list('hosts')) assert.ok(read(file).includes('luma.kaikoh.io'), file)
  for (const file of list('downloads'))
    assert.ok(read(file).includes('https://github.com/kaikoh95/luma'), file)
})

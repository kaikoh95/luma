// The swap of mac/self-update.sh with a dummy app in a temporary folder. Run by mac/test.sh, not by npm test.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync} from 'node:fs'
import {readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const script = fileURLToPath(new URL('../self-update.sh', import.meta.url))

const freePort = () =>
  new Promise(done => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const {port} = server.address()
      server.close(() => done(port))
    })
  })

function dummy(app, {version, port, profile, pids, fails}) {
  const contents = join(app, 'Contents')
  mkdirSync(join(contents, 'MacOS'), {recursive: true})
  mkdirSync(join(contents, 'Resources'))
  for (const to of [join(contents, 'MacOS/Luma'), join(contents, 'Resources/node')])
    copyFileSync(process.execPath, to, constants.COPYFILE_FICLONE)
  writeFileSync(join(contents, 'Resources/version'), version)
  const note = `require('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')`
  writeFileSync(
    join(contents, 'Resources/main.cjs'),
    `${note}
require('node:child_process').spawn(__dirname + '/node', [__dirname + '/server.cjs'], {stdio: 'ignore'})
setInterval(() => {}, 1000)`
  )
  const told = fails ? {ready: false, fault: {code: 'store_newer'}} : {ready: true, fault: null}
  const harm = fails
    ? `const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(join(profile, 'data'))}, 'changed')
fs.writeFileSync(${JSON.stringify(join(profile, 'added'))}, 'new')`
    : ''
  writeFileSync(
    join(contents, 'Resources/server.cjs'),
    `${note}
${harm}
require('node:http').createServer((req, res) => res.end(${JSON.stringify(JSON.stringify({version, ...told}))})).listen(${port}, '127.0.0.1')`
  )
}

const alive = pid => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

async function swap(t, fails) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'luma-update-')))
  const [apps, profile, pids] = [join(root, 'apps'), join(root, 'profile'), join(root, 'pids')]
  const app = join(apps, 'Luma.app')
  const work = join(apps, '.Luma-update')
  const port = await freePort()
  mkdirSync(profile)
  writeFileSync(join(profile, 'data'), 'mine')
  writeFileSync(pids, '')
  dummy(app, {version: '1.0.0', port, profile, pids})
  dummy(join(work, 'Luma.app'), {version: '1.1.0', port, profile, pids, fails})
  const opener = join(root, 'open')
  writeFileSync(
    opener,
    `#!/bin/sh\n"$1/Contents/MacOS/Luma" "$1/Contents/Resources/main.cjs" </dev/null >/dev/null 2>&1 &\n`
  )
  chmodSync(opener, 0o755)
  const started = () => readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number)
  t.after(() => {
    for (const pid of started()) if (alive(pid)) process.kill(pid, 'SIGKILL')
    rmSync(root, {recursive: true, force: true})
  })
  const gone = [spawn('/bin/sleep', ['1']), spawn('/bin/sleep', ['1'])]
  const child = spawn('/bin/bash', [script, app, work, profile, String(port), ...gone.map(p => String(p.pid)), opener], {
    stdio: 'ignore'
  })
  t.after(() => child.kill('SIGKILL'))
  const code = await new Promise(done => child.on('exit', done))
  let answer
  for (let tries = 0; !answer && tries < 50; tries++) {
    answer = await fetch(`http://127.0.0.1:${port}/v1/start`).then(
      reply => reply.json(),
      () => new Promise(done => setTimeout(done, 100))
    )
  }
  return {code, answer, apps, app, profile, root}
}

test('a good new version takes the place of the app, and nothing else is left', {timeout: 40000}, async t => {
  const {code, answer, apps, app, profile, root} = await swap(t, false)
  assert.equal(code, 0)
  assert.equal(answer.version, '1.1.0')
  assert.equal(readFileSync(join(app, 'Contents/Resources/version'), 'utf8'), '1.1.0')
  assert.deepEqual(readdirSync(apps), ['Luma.app'])
  assert.deepEqual(readdirSync(profile), ['data'])
  assert.equal(existsSync(join(root, 'profile.before-update')), false)
})

test('a new version that tells a fault gives way to the old app and the profile of before', {timeout: 60000}, async t => {
  const {code, answer, apps, app, profile, root} = await swap(t, true)
  assert.equal(code, 1)
  assert.equal(answer.version, '1.0.0')
  assert.equal(readFileSync(join(app, 'Contents/Resources/version'), 'utf8'), '1.0.0')
  assert.deepEqual(readdirSync(apps), ['Luma.app'])
  assert.deepEqual(readdirSync(profile).sort(), ['data', 'update-failed'])
  assert.equal(readFileSync(join(profile, 'data'), 'utf8'), 'mine')
  assert.deepEqual(readdirSync(root).sort(), ['apps', 'open', 'pids', 'profile'])
})

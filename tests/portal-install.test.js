// Runs the macOS installer's own test, tests/portal-retention.test.py. That
// test works in a disposable home with stand-ins for every service program.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const repo=dirname(dirname(fileURLToPath(import.meta.url)))

// Why the installer's test cannot run here, or false when it can.
function unavailable(){
  if(process.platform!=='darwin') return 'The portal installer runs on macOS only'
  // On a Mac without the command line tools /usr/bin/python3 opens an install
  // dialog when it runs. xcode-select says where the tools are without one.
  const developer=spawnSync('/usr/bin/xcode-select',['-p'],{encoding:'utf8',timeout:10000})
  if(developer.status!==0 || !existsSync(join(developer.stdout.trim(),'usr/bin/python3')))
    return 'The Xcode command line tools, which provide python3, are not installed'
  if(spawnSync('/usr/bin/python3',['-I','-B','-c','pass'],{timeout:20000}).status!==0) return '/usr/bin/python3 cannot start'
  return false
}

test('the macOS portal installer passes its own test',{skip:unavailable()},()=>{
  const run=spawnSync('/usr/bin/python3',['-I','-B','tests/portal-retention.test.py'],{cwd:repo,encoding:'utf8',timeout:240000})
  assert.equal(run.status,0,run.stdout+run.stderr+(run.error?String(run.error):''))
})

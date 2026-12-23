// The documented portal check runs the installer on a Mac that may hold a
// live portal, behind stand-ins for launchctl, npm and cloudflared. It must
// refuse an installer that could reach past them, before it runs anything.
// Each case gives the check a copy of the installer in a temporary folder
// that holds nothing else, so the installer itself is never run here.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const scripts=fileURLToPath(new URL('../scripts/',import.meta.url))
const skip=!existsSync('/bin/bash') && 'The portal check is a bash script'
const searches='export PATH="$(dirname "$node"):$PATH"'

function check(t,change){
  const root=mkdtempSync(join(tmpdir(),'luma-check-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'scripts'))
  copyFileSync(join(scripts,'check-portal-macos.sh'),join(root,'scripts/check-portal-macos.sh'))
  const installer=readFileSync(join(scripts,'portal-macos.sh'),'utf8')
  const changed=change?change(installer):installer
  if(change) assert.notEqual(changed,installer,'The installer no longer has the line this test changes')
  writeFileSync(join(root,'scripts/portal-macos.sh'),changed)
  // No Node.js is at this path, so a check that passes its guards stops at its next step.
  return spawnSync('/bin/bash',[join(root,'scripts/check-portal-macos.sh')],
    {env:{PATH:'/usr/bin:/bin',HOME:root,LUMA_NODE:join(root,'no-node')},encoding:'utf8',timeout:20000})
}

// The check shows the line it refuses, then says why in one plain line.
function refused(t,change,shown,reason){
  const run=check(t,change)
  const lines=run.stderr.split('\n').filter(Boolean)
  assert.equal(lines.length,2,run.stderr+String(run.error??''))
  assert.ok(lines[0].endsWith(shown),lines[0])
  assert.equal(lines[1],reason+' This check cannot run it safely.')
  assert.equal(run.status,1)
  assert.equal(run.stdout,'')
}

test('the portal check refuses an installer that names a service program by its path',{skip},t=>{
  const named='/bin/launchctl bootout "$domain/$label"'
  refused(t,text=>text.replace(/^ *launchctl bootout .*$/m,()=>named),named,'The installer names a service program by its path.')
})

test('the portal check refuses an installer that searches another directory before the stand-ins',{skip},t=>{
  const first='export PATH="/usr/bin:/bin:$(dirname "$node"):$PATH"'
  refused(t,text=>text.replace(searches,()=>first),first,'The installer changes PATH in a way this check does not know.')
})

test('the portal check refuses an installer that sets PATH for one command',{skip},t=>{
  const once='PATH=/usr/bin:/bin launchctl print "$domain/$tunnel"'
  refused(t,text=>text.replace(searches,()=>searches+'\n'+once),once,'The installer changes PATH in a way this check does not know.')
})

test('the portal check does not refuse the installer as it is',{skip},t=>{
  assert.doesNotMatch(check(t).stderr,/cannot run it safely/)
})

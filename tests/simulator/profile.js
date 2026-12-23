// A made-up data folder in today's format, for the import (Contract 4F). Everything in it is invented.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const chunkSize = 384*1024
const uuid = (head, n) => head+'-0000-4000-8000-'+String(n).padStart(12, '0')
const sha = value => createHash('sha256').update(value).digest('hex')
const at = day => '2026-11-'+String(day).padStart(2, '0')+'T10:00:00.000Z'
// Bytes that are the same at every run and that differ from piece to piece.
const noise = (size, seed) => Buffer.from(Uint8Array.from({length:size}, (_, i)=>(i*31+seed+(i>>>12))&255))

export const ids = Object.freeze({
  member:uuid('3e3be100', 1), phone:uuid('de71ce00', 1),
  diagram:uuid('a07e0000', 1), draft:uuid('a07e0000', 2), recorded:uuid('a07e0000', 3), withheld:uuid('a07e0000', 4),
  toDelete:uuid('a07e0000', 5), unreadable:uuid('a07e0000', 6), members:uuid('a07e0000', 7),
  recording:uuid('f11e0000', 1), attached:uuid('f11e0000', 2), transcript:uuid('f11e0000', 3),
  oldTranscript:uuid('f11e0000', 4), dropped:uuid('f11e0000', 5),
  chat:uuid('c4a70000', 1), turn:uuid('70c40000', 1), schedule:uuid('5c4ed000', 1), goal:uuid('60a10000', 1),
  original:uuid('0a161000', 1), clip:uuid('c11b0000', 1)
})

// Both spellings of one word: composed and decomposed. A lossless copy keeps each as it is.
const word = 'caf\u00e9', spelled = 'cafe\u0301'
export const diagramText = '# Release plan\r\n\r\nThe '+word+' and the '+spelled+' open.\r\n\r\n```mermaid\r\nflowchart LR\r\n  Build --> QA\r\n  QA -->|passed| Release\r\n```\r\n'

// One made-up row for every other key of luma.json that today writes, a clip with its file, and the files outside it.
async function whole (dir, data) {
  const clip=noise(64, 13)
  await writeFile(join(dir, 'attachments', ids.clip), clip)
  await mkdir(join(dir, 'web-workspaces'))
  await writeFile(join(dir, 'web-workspaces', sha(ids.phone)+'.json'),
    JSON.stringify({pool:'made-up', access:'made-up', revision:1, box:noise(32, 17).toString('base64url')}))
  await mkdir(join(dir, 'secrets'))
  await writeFile(join(dir, 'secrets', 'local-universe-key'), 'made-up')
  await writeFile(join(dir, 'secrets', 'universe-settings.json'), '{}')
  await writeFile(join(dir, 'universe-system-guidance.txt'), 'Made-up words.')
  const account=ids.member, later=Date.parse('2126-01-01T00:00:00.000Z')
  Object.assign(data, {
    network:'192.0.2.1', jobs:[{id:'made-up-job', from:'mac', target:'mac', action:'note', value:'A made-up request.',
      status:'complete', createdAt:at(17)}],
    timers:[{id:'made-up-timer', seconds:60, endsAt:later}],
    clips:[{id:ids.clip, accountId:'owner', from:'mac', kind:'file', name:'clip.bin', mime:'application/octet-stream',
      size:clip.length, createdAt:at(17)}],
    clipRetention:{[account]:30}, clipRevisions:{owner:1},
    shares:[{deviceId:ids.phone, accountId:account, capabilities:['note']}],
    destinations:[{sender:ids.phone, target:'mac'}], assistAccounts:['owner'],
    notePreviews:[{id:ids.diagram, requestId:'made-up-preview', state:'ready', text:'A made-up preview.'}],
    retiredNotePreviews:['made-up-older-preview'], sharedNoteIds:[ids.diagram],
    chatArchives:{mac:[ids.chat]}, retiredTurns:[[uuid('70c40000', 2), later]],
    workflows:[{id:'made-up-workflow', name:'A made-up workflow', steps:[]}],
    beamWorkflows:[{id:'made-up-beam-workflow', name:'A made-up beam workflow', steps:[]}],
    usage:{owner:{total:{input:1, output:1}}}, pool:{name:'Made-up pool'}, webOrigin:'https://luma.invalid',
    agentSettings:{provider:'made-up'}, agentConnectors:{'made-up':false}, workerPreferences:{'made-up':'auto'},
    featureRoutes:{'made-up':{model:'made-up'}}, chatRoute:{model:'made-up'}, noteWriter:'made-up',
    noteWriterPreference:{model:'made-up'}, beams:[{id:'made-up-beam', name:'A made-up beam'}], beamDefault:'made-up-beam',
    screenLink:{'made-up':true}, screenLinkTrust:{'made-up':true}, terminalLink:{'made-up':true},
    linkAttempts:[['made-up',1]]
  })
  Object.assign(data.cloud, {machineId:'made-up-machine', origin:'https://luma.invalid', signedOut:true})
}

export async function makeProfile (dir, {whole:all=false}={}) {
  const notes = join(dir, 'attachments', 'notes')
  await mkdir(notes, {recursive:true})
  const blob = async (id, bytes) => { await writeFile(join(notes, id), bytes); return bytes }
  const recording = await blob(ids.recording, noise(2*chunkSize+1234, 7))
  const attached = await blob(ids.attached, Buffer.from('A made-up list.\r\nOne, two.\n'))
  const transcript = await blob(ids.transcript, Buffer.from('\ufeffThe made-up stand-up, corrected.'))
  const oldTranscript = await blob(ids.oldTranscript, Buffer.from('The made-up stand-up, as first heard.'))
  const dropped = await blob(ids.dropped, Buffer.from('Only the published note still has this file.'))
  const file = (id, name, kind, mime, bytes, more={}) => ({id, name, kind, mime, size:bytes.length, fingerprint:sha(bytes), ...more})
  const sidecar = (id, bytes) => ({id, size:bytes.length})
  const heard = (transcriptId, bytes, anchor) => file(ids.recording, 'stand-up.webm', 'audio', 'audio/webm', recording,
    {sound:true, duration:42, transcript:sidecar(transcriptId, bytes), anchor})
  const list = file(ids.attached, 'list.txt', 'file', 'text/plain', attached)

  const data = {
    profile:{name:'Sample Owner', intelligence:true}, network:null, jobs:[], timers:[], clips:[], shares:[], destinations:[],
    accounts:[{id:'owner', role:'owner', name:'Sample Owner'}, {id:ids.member, role:'member', name:'Sample Member'}],
    devices:[{id:ids.phone, name:'Sample phone', platform:'ios', accountId:ids.member, capabilities:[]}],
    notes:[
      {id:ids.diagram, text:diagramText, createdAt:at(1), updatedAt:at(2), pinned:true},
      {id:ids.draft, text:'Opening hours, being rewritten.', createdAt:at(3), updatedAt:at(5), draft:true,
        published:{id:ids.draft, text:'Opening hours as they went out.', createdAt:at(3), updatedAt:at(4),
          attachments:[file(ids.dropped, 'old.txt', 'file', 'text/plain', dropped, {anchor:7})]}},
      // The draft moved the recording and corrected its transcript. The published copy keeps both as they were.
      {id:ids.recorded, text:'Stand-up\nWhat was said, and a list.', createdAt:at(6), updatedAt:at(8), draft:true,
        attachments:[heard(ids.transcript, transcript, 9), list],
        published:{id:ids.recorded, text:'Stand-up\nWhat was said.', createdAt:at(6), updatedAt:at(7),
          attachments:[heard(ids.oldTranscript, oldTranscript, 8)]}},
      {id:ids.withheld, text:'Held back until the owner decides.', createdAt:at(9)},
      {id:ids.toDelete, text:'This one goes after the import.', createdAt:at(10)},
      {id:ids.unreadable, text:4711, createdAt:at(11)}
    ],
    memberNotes:{[ids.member]:[{id:ids.members, text:'A member\u2019s shopping list.', createdAt:at(12)}]},
    chatRuns:[{chatId:ids.chat, turnId:ids.turn, self:'mac', account:'owner', target:'mac', requestedTarget:'mac',
      text:'Keep the list on the machine mac.', updatedAt:at(13), state:'complete', detail:'Done', reply:'Kept.',
      chatSelection:{target:'mac', host:'mac', model:'made-up'}}],
    schedules:[{id:ids.schedule, owner:'mac', name:'Morning check', firstAt:at(14), nextAt:at(15), cadence:'daily',
      timeZone:'Etc/UTC', minutes:0, autoRun:false, status:'paused', lastAt:'', lastResult:'', lastGoalId:'', history:[],
      template:{brief:'Check the list', mode:'routine', target:'mac', steps:[{kind:'action', target:'mac', state:'queued'}]}}],
    goals:[{id:ids.goal, owner:'mac', mode:'routine', brief:'Tidy the list', target:'mac', currentTarget:'mac', index:0, state:'planned',
      createdAt:at(16), steps:[{kind:'wait', title:'Wait', state:'queued', detail:''}]}],
    cloud:{localWork:{noteIds:[ids.withheld], chatIds:[], workflowIds:[], goalIds:[ids.goal], scheduleIds:[], reviewed:false}}
  }
  if(all) await whole(dir, data)
  await writeFile(join(dir, 'luma.json'), JSON.stringify(data))

  // The files of the chat, as hub/agent-tools.js names and writes them.
  const key = sha('mac').slice(0, 32)+'-'+sha(JSON.stringify(['mac', ids.chat]))
  await mkdir(join(dir, 'agent-workspaces'))
  await writeFile(join(dir, 'agent-workspaces', key+'.json'),
    JSON.stringify({version:1, key, files:[{name:'list.md', text:'- one\r\n- two\n'}]}))

  // The local Universe: ciphertext whose key is nowhere in this folder.
  await mkdir(join(dir, 'local-universe'))
  await writeFile(join(dir, 'local-universe', 'graph.json'),
    JSON.stringify({version:uuid('0e510000', 1), ciphertext:noise(96, 3).toString('base64url')}))
  await writeFile(join(dir, 'local-universe', ids.original+'.box'), noise(200, 11))
  return {data, ids}
}

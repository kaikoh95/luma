import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { deviceKeys, raw, seal } from '../web/workspace-crypto.js'
import { createWorkspace } from '../hub/workspace.js'
import * as own from '../hub/workspace-uploads.js'
import { CHUNK, account, channel, host, keys, noteRow, pieceOf, recording, replicaRow, request, reservation,
  seedChanges, take, webmHead, workspace } from './simulator/upload-child.js'

const child=fileURLToPath(new URL('./simulator/upload-child.js', import.meta.url))

async function folder (t) {
  const dir=await mkdtemp(join(tmpdir(), 'luma-uploads-'))
  t.after(()=>rm(dir, {recursive:true, force:true}))
  await writeFile(join(dir, 'store'), JSON.stringify({entries:[], changes:seedChanges()})+'\n')
  return dir
}
async function setup (t) {
  const dir=await folder(t)
  const {journal, uploads}=host(dir)
  t.after(()=>journal.close())
  const put=(...changes)=>journal.transact(()=>({changes, flush:true}))
  const view=journal.view
  const send=async(indexes, upload='upload-1', bytes=recording)=>{
    for(const index of indexes) assert.equal((await uploads.piece(channel, {upload, index, bytes:pieceOf(bytes, index)})).ok, true)
  }
  return {dir, journal, uploads, put, view, send}
}

// Runs the child to its end, or ends it by its process ID at the point it names.
function run (dir, point, mode) {
  return new Promise((resolve, reject)=>{
    const proc=spawn(process.execPath, [child, dir, point??'', ...mode ? [mode] : []], {stdio:['ignore','pipe','pipe']})
    let out='', err=''
    const timer=setTimeout(()=>proc.kill('SIGKILL'), 30000)
    proc.stdout.on('data', chunk=>{
      out+=chunk
      if(point && out.includes('at '+point+'\n')) proc.kill('SIGKILL')
    })
    proc.stderr.on('data', chunk=>{ err+=chunk })
    proc.on('close', (code, signal)=>{
      clearTimeout(timer)
      if(point && signal==='SIGKILL' && out.includes('at '+point)) return resolve(null)
      const done=out.split('\n').find(line=>line.startsWith('done '))
      done && code===0 ? resolve(JSON.parse(done.slice(5))) : reject(new Error(point+': '+code+' '+signal+' '+out+err))
    })
  })
}

async function joined (dir) {
  const {journal, uploads}=host(dir)
  const view=journal.view
  const file=await uploads.pieces('file-1')
  const bytes=[]
  for(let index=0; index<file.pieces; index++) bytes.push(await file.read(index))
  const out={media:view.rows('media').length, edits:view.rows('edits').length, files:view.row('notes','note-1').body.files,
    state:view.row('uploads','upload-1').state, hash:await raw(Buffer.concat(bytes))}
  await journal.close()
  return out
}

const points=['begin:append-before', 'begin:append-after',
  ...[0,1,2].flatMap(i=>['write-before','append-before','append-after'].map(at=>'piece-'+i+':'+at)),
  'finish:append-before', 'finish:append-after']

test('a child is ended by its process ID before and after each write and around the last append: one file, the right hash, and only what is missing is sent again', async t=>{
  for(const point of points){
    const dir=await folder(t)
    assert.equal(await run(dir, point), null, point+' was not reached')
    const result=await run(dir)
    const [step, at]=point.split(':')
    // A piece counts from the moment its name stands in the journal.
    const have=step==='finish' ? 3 : step==='begin' ? 0 : Number(step.slice(6))+(at==='append-after' ? 1 : 0)
    assert.deepEqual(result.got, [0,1,2].map(i=>i<have), point)
    assert.deepEqual(result.sent, [0,1,2].filter(i=>i>=have), point)
    assert.equal(result.first.ok, true, point)
    assert.deepEqual(result.again, result.first, point)
    assert.deepEqual(await joined(dir), {media:1, edits:1, files:['file-1'], state:'done', hash:await raw(recording)}, point)
  }
})

test('an edit of the note between two pieces changes nothing for the upload', async t=>{
  const {uploads, put, view, send}=await setup(t)
  await uploads.begin(channel, await request())
  await send([0])
  const edited=noteRow('note-1', {revision:2})
  edited.body.text='new line\nfirst\nsecond\n'
  await put({table:'notes', id:'note-1', value:edited})
  assert.equal((await uploads.status(channel, {upload:'upload-1'})).state, 'open')
  await send([1,2])
  assert.deepEqual(await uploads.finish(channel, {upload:'upload-1'}), {ok:true, revision:1, n:1})
  const note=view.row('notes','note-1')
  assert.equal(note.revision, 3)
  assert.equal(note.body.text, edited.body.text)
  assert.deepEqual(note.body.files, ['file-1'])
  // The anchor stood before 'second' and stands there still.
  assert.equal(view.row('media','file-1').body.anchor, 'new line\nfirst\n'.length)
})

test('a paused upload keeps its pieces and goes on after restore and after attach. discard alone removes them', async t=>{
  const {dir, uploads, put, view, send}=await setup(t)
  const tombstone=noteRow('note-1', {status:'deleted', revision:2, body:{text:'', diagrams:[], published:null, files:[]}})
  const pause=id=>({table:'uploads', id, value:{...view.row('uploads', id), state:'paused', reason:'note_deleted'}})
  const second={...await request(), upload:'upload-2', file:'file-2'}
  const third={...await request(), upload:'upload-3', file:'file-3'}
  for(const given of [await request(), second, third]){
    await uploads.begin(channel, given)
    await send([0], given.upload)
  }
  // As submit writes it: the tombstone and the pause in one append.
  await put({table:'notes', id:'note-1', value:tombstone}, pause('upload-1'), pause('upload-2'), pause('upload-3'))
  const stored=file=>readdirSync(join(dir, 'chunks', file))
  assert.deepEqual(await uploads.status(channel, {upload:'upload-1'}),
    {ok:true, state:'paused', reason:'note_deleted', got:[await raw(pieceOf(recording, 0)), null, null]})
  assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index:1, bytes:pieceOf(recording, 1)}), {ok:false, code:'invalid_input'})
  assert.deepEqual(await uploads.finish(channel, {upload:'upload-1'}), {ok:false, code:'invalid_input'})
  assert.deepEqual(await uploads.choose(channel, {upload:'upload-1', choice:'restore'}), {ok:false, code:'invalid_input'})
  assert.deepEqual(stored('file-1'), ['0'])

  await put({table:'notes', id:'note-1', value:noteRow('note-1', {revision:3})})
  assert.deepEqual(await uploads.choose(channel, {upload:'upload-1', choice:'restore'}), {ok:true, state:'open'})
  await send([1,2])
  assert.equal((await uploads.finish(channel, {upload:'upload-1'})).ok, true)

  await put({table:'notes', id:'note-2', value:noteRow('note-2')})
  assert.deepEqual(await uploads.choose(channel, {upload:'upload-2', choice:'attach', note:'note-2'}), {ok:true, state:'open'})
  await send([1,2], 'upload-2')
  assert.equal((await uploads.finish(channel, {upload:'upload-2'})).ok, true)
  assert.deepEqual(view.row('notes','note-2').body.files, ['file-2'])
  assert.equal(view.row('media','file-2').body.note, 'note-2')
  assert.equal(view.row('media','file-2').body.anchor, null)

  assert.deepEqual(stored('file-3'), ['0'])
  assert.deepEqual(await uploads.choose(channel, {upload:'upload-3', choice:'discard'}), {ok:true, state:'discarded'})
  assert.equal(existsSync(join(dir, 'chunks', 'file-3')), false)
  assert.equal(await uploads.pieces('file-3'), null)
  assert.deepEqual(await uploads.choose(channel, {upload:'upload-1', choice:'discard'}), {ok:false, code:'invalid_input'})
  assert.equal(stored('file-1').length, 3)
})

test('other bytes under a taken index, a wrong size and a wrong hash at finish are refused and nothing is joined', async t=>{
  const {uploads, view, send}=await setup(t)
  const nothing=()=>{
    assert.deepEqual(view.rows('media'), [])
    assert.deepEqual(view.rows('edits'), [])
    assert.deepEqual(view.row('notes','note-1'), noteRow('note-1'))
  }
  await uploads.begin(channel, await request())
  await send([0])
  assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index:0, bytes:pieceOf(recording, 1)}), {ok:false, code:'key_reused'})
  assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index:1, bytes:Buffer.alloc(10)}), {ok:false, code:'invalid_input'})

  const short={...await request(), upload:'upload-2', file:'file-2', size:recording.length+1}
  await uploads.begin(channel, short)
  await send([0,1,2], 'upload-2')
  assert.deepEqual(await uploads.finish(channel, {upload:'upload-2'}), {ok:false, code:'invalid_input'})

  const wrong={...await request(), upload:'upload-3', file:'file-3', raw:await raw(Buffer.from('other'))}
  await uploads.begin(channel, wrong)
  await send([0,1,2], 'upload-3')
  assert.deepEqual(await uploads.finish(channel, {upload:'upload-3'}), {ok:false, code:'invalid_input'})
  nothing()
})

test('the media row of a finished upload has the body of Contract 4F, and the pieces of an open one are those that got names', async t=>{
  const {uploads, view, send}=await setup(t)
  await uploads.begin(channel, await request())
  await send([2,0])
  const open=await uploads.pieces('file-1')
  assert.deepEqual({...open, read:undefined}, {file:'file-1', size:recording.length, raw:await raw(recording), pieces:3,
    got:[await raw(pieceOf(recording, 0)), null, await raw(pieceOf(recording, 2))], read:undefined})
  assert.deepEqual(Buffer.from(await open.read(2)), pieceOf(recording, 2))
  await send([1])
  await uploads.finish(channel, {upload:'upload-1'})
  assert.deepEqual(view.row('media','file-1').body, {type:'audio/webm', transcript:null, sha:await raw(recording), name:'take.webm',
    kind:'audio', size:recording.length, raw:await raw(recording), pieces:3, note:'note-1', anchor:6, sound:null,
    duration:null, was:null})
  const {n, at, digest, ...receipt}=view.row('edits','upload.upload-1')
  assert.deepEqual(receipt, {id:'upload.upload-1', workspace, account, device:'device-1', kind:'media', item:'file-1',
    base:null, outcome:'applied', revision:1, held:null})
  const done=await uploads.pieces('file-1')
  assert.deepEqual(done.got, await Promise.all([0,1,2].map(i=>raw(pieceOf(recording, i)))))
})

test('a device without an active replica, another account and a withheld note over the relay are refused', async t=>{
  const {uploads, put}=await setup(t)
  const given=await request()
  assert.deepEqual(await uploads.begin({...channel, device:'device-9'}, given), {ok:false, code:'not_connected'})
  assert.deepEqual(await uploads.begin({...channel, account:'acct-2'}, given), {ok:false, code:'not_found'})
  assert.equal((await uploads.begin(channel, given)).ok, true)
  assert.equal((await uploads.begin(channel, given)).ok, true)
  assert.deepEqual(await uploads.begin(channel, {...given, name:'other.webm'}), {ok:false, code:'key_reused'})
  assert.deepEqual(await uploads.begin(channel, {...given, upload:'upload-2'}), {ok:false, code:'key_reused'})
  // A disk that ignores case would give both one folder.
  assert.deepEqual(await uploads.begin(channel, {...given, upload:'upload-2', file:'FILE-1'}), {ok:false, code:'key_reused'})
  assert.deepEqual(await uploads.begin(channel, {...given, upload:'upload-2', file:'../x'}), {ok:false, code:'invalid_input'})
  assert.deepEqual(await uploads.begin(channel, {...given, upload:'upload-2', file:'file-2', size:32*1024*1024+1, pieces:86}),
    {ok:false, code:'invalid_input'})
  await put({table:'notes', id:'note-1', value:noteRow('note-1', {withheld:true})},
    {table:'replicas', id:'device-2', value:replicaRow('device-2', {via:'relay'})})
  assert.deepEqual(await uploads.status({...channel, device:'device-2'}, {upload:'upload-1'}), {ok:false, code:'not_found'})
  assert.equal((await uploads.status(channel, {upload:'upload-1'})).ok, true)
})

test('the sizes, the list of types and the answers of fileType equal those of hub/files.js', async()=>{
  // In this order: hub/files.js loaded first ends in a cycle.
  await import('../hub/core.js')
  const files=await import('../hub/files.js')
  assert.equal(own.chunkSize, files.chunkSize)
  assert.equal(own.maxFile, files.maxFile)
  const listed=name=>/mediaTypes=new Set\(\[([^\]]*)\]/.exec(readFileSync(new URL('../hub/'+name, import.meta.url), 'utf8'))[1]
    .split(',').map(each=>each.trim().slice(1,-1))
  const types=listed('files.js')
  assert.deepEqual(listed('workspace-uploads.js'), types)
  const none=Buffer.from('plain')
  const headers=[...types, ...types.map(type=>' '+type.toUpperCase()+'; codecs=x'), 'application/x-unknown', 'image/png', '']
  const signatures=['89504e470d0a1a0a', 'ffd8ffe0', '474946383761', '474946383961', '524946460000000057454250']
  for(const header of headers) for(const sample of [none, ...signatures.map(hex=>Buffer.from(hex, 'hex'))])
    assert.deepEqual(own.fileType(header, sample), files.fileType(header, sample), header+' '+sample.toString('hex'))
})

test('pieces gives the files that a universes row lists, and begin refuses their IDs with key_reused', async t=>{
  const {dir, uploads, put}=await setup(t)
  const sealed=Buffer.from('ciphertext of a local universe')
  const head=Buffer.alloc(4)
  head.writeUInt32BE(1)
  await mkdir(join(dir, 'chunks', 'universe-file'), {recursive:true})
  await writeFile(join(dir, 'chunks', 'universe-file', '0'),
    Buffer.concat([head, await seal(keys.current().key, [account, workspace, 'chunk', 'universe-file', 0, 1], sealed)]))
  const listed={id:'universe-file', name:'universe.json', size:sealed.length, raw:await raw(sealed), pieces:1}
  await put({table:'universes', id:'universe-1', value:{...noteRow('universe-1'), kind:'universe', status:'locked', body:{files:[listed]}}})
  const found=await uploads.pieces('universe-file')
  assert.deepEqual({...found, read:undefined},
    {file:'universe-file', size:sealed.length, raw:listed.raw, pieces:1, got:[listed.raw], read:undefined})
  assert.deepEqual(Buffer.from(await found.read(0)), sealed)
  for(const file of ['universe-file', 'Universe-File'])
    assert.deepEqual(await uploads.begin(channel, {...await request(), file}), {ok:false, code:'key_reused'})
})

test('a piece of a discarded upload is invalid_input, also one that had a name', async t=>{
  const {uploads, send}=await setup(t)
  await uploads.begin(channel, await request())
  await send([0])
  await uploads.choose(channel, {upload:'upload-1', choice:'discard'})
  for(const index of [0,1])
    assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index, bytes:pieceOf(recording, index)}),
      {ok:false, code:'invalid_input'})
})

test('a stored piece that no longer has the raw it was acknowledged with is written anew when the same bytes come again, and finish is invalid_input until then', async t=>{
  const {dir, uploads, view, send}=await setup(t)
  await uploads.begin(channel, await request())
  await send([0,1,2])
  const names=await Promise.all([0,1,2].map(i=>raw(pieceOf(recording, i))))
  const path=index=>join(dir, 'chunks', 'file-1', String(index))
  const damaged=readFileSync(path(1))
  damaged[40]^=1
  await writeFile(path(1), damaged)
  await rm(path(2))
  assert.deepEqual(await uploads.finish(channel, {upload:'upload-1'}), {ok:false, code:'invalid_input'})
  assert.deepEqual(view.rows('media'), [])
  const left=[names[0], null, null]
  assert.deepEqual((await uploads.status(channel, {upload:'upload-1'})).got, left)
  assert.deepEqual((await uploads.begin(channel, await request())).got, left)
  assert.deepEqual((await uploads.pieces('file-1')).got, left)
  assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index:1, bytes:pieceOf(recording, 0)}), {ok:false, code:'key_reused'})
  await send([1,2])
  assert.deepEqual((await uploads.status(channel, {upload:'upload-1'})).got, names)
  assert.equal((await uploads.finish(channel, {upload:'upload-1'})).ok, true)
})

test('attach refuses where nothing of the file was read', async t=>{
  const {uploads, put, view}=await setup(t)
  await uploads.begin(channel, await request())
  await put({table:'notes', id:'note-1', value:noteRow('note-1', {status:'deleted', revision:2})})
  // The note is back between what finish saw and what it writes.
  const restored=put({table:'notes', id:'note-1', value:noteRow('note-1', {revision:3})})
  const finished=uploads.finish(channel, {upload:'upload-1'})
  await restored
  assert.deepEqual(await finished, {ok:false, code:'invalid_input'})
  assert.deepEqual(view.rows('media'), [])
})

test('a stored piece that was cut to 0 or to 3 bytes counts as not there: status, begin, pieces and finish answer, and the same bytes write it anew', async t=>{
  const {dir, uploads, send}=await setup(t)
  await uploads.begin(channel, await request())
  await send([0,1,2])
  const names=await Promise.all([0,1,2].map(i=>raw(pieceOf(recording, i))))
  const path=join(dir, 'chunks', 'file-1', '1')
  for(const length of [0,3]){
    await writeFile(path, readFileSync(path).subarray(0, length))
    const left=[names[0], null, names[2]]
    assert.deepEqual((await uploads.status(channel, {upload:'upload-1'})).got, left)
    assert.deepEqual((await uploads.begin(channel, await request())).got, left)
    assert.deepEqual((await uploads.pieces('file-1')).got, left)
    assert.deepEqual(await uploads.finish(channel, {upload:'upload-1'}), {ok:false, code:'invalid_input'})
    assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index:1, bytes:pieceOf(recording, 1)}), {ok:true, got:names})
  }
  assert.equal((await uploads.finish(channel, {upload:'upload-1'})).ok, true)
})

test('the answer of a piece names only the pieces that are intact', async t=>{
  const {dir, uploads, send}=await setup(t)
  await uploads.begin(channel, await request())
  await send([0])
  await writeFile(join(dir, 'chunks', 'file-1', '0'), Buffer.alloc(0))
  const answered=[null, await raw(pieceOf(recording, 1)), null]
  // A new piece, and the same one again.
  for(let i=0; i<2; i++)
    assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index:1, bytes:pieceOf(recording, 1)}), {ok:true, got:answered})
})

const textOf=(x={})=>({...noteRow('note-1', x), body:{...noteRow('note-1').body, ...x.body}})
const reserveRow=(view, x)=>({table:'uploads', id:'upload-1', value:{...view.row('uploads','upload-1'), ...x}})
const mediaRow=(id, body)=>({table:'media', id, value:{...noteRow(id), kind:'media', body}})
const stored=dir=>readFileSync(join(dir, 'store'), 'utf8')

test('reserve, edit the text before it, open, send, finish: the anchor stands where the reserved block was', async t=>{
  const {uploads, put, view, send}=await setup(t)
  assert.deepEqual(await uploads.begin(channel, await reservation()), {ok:true, state:'reserved', got:[]})
  assert.deepEqual(await uploads.begin(channel, await reservation()), {ok:true, state:'reserved', got:[]})
  assert.deepEqual(await uploads.begin(channel, {...await reservation(), name:'other.webm'}), {ok:false, code:'key_reused'})
  assert.deepEqual(await uploads.finish(channel, {upload:'upload-1'}), {ok:false, code:'invalid_input'})
  assert.deepEqual(await uploads.piece(channel, {upload:'upload-1', index:0, bytes:pieceOf(recording, 0)}), {ok:false, code:'invalid_input'})
  assert.equal(await uploads.pieces('file-1'), null)
  // As submit writes an edit: the text, and the anchor of the reserved upload with it.
  await put({table:'notes', id:'note-1', value:textOf({revision:2, body:{text:'new line\nfirst\nsecond\n'}})},
    reserveRow(view, {anchor:'new line\nfirst\n'.length}))
  // The second begin still has the anchor of the start, and it may come again after a lost answer.
  const opened={ok:true, state:'open', got:[null,null,null]}
  assert.deepEqual(await uploads.begin(channel, await take()), opened)
  assert.deepEqual(await uploads.begin(channel, await take()), opened)
  assert.deepEqual(await uploads.begin(channel, {...await take(), duration:5}), {ok:false, code:'key_reused'})
  await put({table:'notes', id:'note-1', value:textOf({revision:3, body:{text:'title\nnew line\nfirst\nsecond\n'}})})
  await send([0,1,2])
  assert.equal((await uploads.finish(channel, {upload:'upload-1'})).ok, true)
  const {body}=view.row('media','file-1')
  assert.equal(body.anchor, 'title\nnew line\nfirst\n'.length)
  assert.deepEqual([body.block, body.sound, body.duration], ['block-1', true, 4])
})

test('the process is ended before and after each piece and before and after the append of finish: one file, attached once', async t=>{
  for(const point of ['reserve:append-before', 'reserve:append-after', ...points]){
    const dir=await folder(t)
    assert.equal(await run(dir, point, 'take'), null, point+' was not reached')
    const result=await run(dir, null, 'take')
    assert.equal(result.first.ok, true, point)
    assert.deepEqual(result.again, result.first, point)
    assert.deepEqual(await joined(dir), {media:1, edits:1, files:['file-1'], state:'done', hash:await raw(recording)}, point)
  }
})

test('a deletion while reserved leaves it reserved with note_deleted, and one while sending pauses it. Each choice on both', async t=>{
  const gone=()=>textOf({status:'deleted', revision:2, body:{text:''}})
  for(const sending of [false, true]) for(const choice of ['restore', 'attach', 'discard']){
    const label=(sending ? 'sending ' : 'reserved ')+choice
    const {dir, uploads, put, view, send}=await setup(t)
    await uploads.begin(channel, await reservation())
    if(sending){
      await uploads.begin(channel, await take())
      await send([0])
    }
    const state=sending ? 'paused' : 'reserved'
    // As submit writes it: the tombstone and the mark in one append.
    await put({table:'notes', id:'note-1', value:gone()}, reserveRow(view, {state, reason:'note_deleted'}))
    const status=await uploads.status(channel, {upload:'upload-1'})
    assert.deepEqual([status.state, status.reason], [state, 'note_deleted'], label)
    assert.deepEqual(await uploads.finish(channel, {upload:'upload-1'}), {ok:false, code:'invalid_input'}, label)
    assert.deepEqual(await uploads.choose(channel, {upload:'upload-1', choice:'restore'}), {ok:false, code:'invalid_input'}, label)
    const on=choice==='attach' ? 'note-2' : 'note-1'
    if(choice==='restore') await put({table:'notes', id:'note-1', value:textOf({revision:3})})
    if(choice==='attach') await put({table:'notes', id:'note-2', value:noteRow('note-2')})
    const chosen=await uploads.choose(channel, {upload:'upload-1', choice, note:'note-2'})
    if(choice==='discard'){
      assert.deepEqual(chosen, {ok:true, state:'discarded'}, label)
      assert.equal(existsSync(join(dir, 'chunks', 'file-1')), false, label)
      assert.deepEqual(view.rows('media'), [], label)
      continue
    }
    assert.deepEqual(chosen, {ok:true, state:sending ? 'open' : 'reserved'}, label)
    if(!sending) assert.equal((await uploads.begin(channel, {...await take(), note:on})).state, 'open', label)
    await send(sending ? [1,2] : [0,1,2])
    assert.equal((await uploads.finish(channel, {upload:'upload-1'})).ok, true, label)
    assert.deepEqual(view.row('notes', on).body.files, ['file-1'], label)
    assert.equal(view.row('media','file-1').body.anchor, choice==='restore' ? 6 : null, label)
  }

  // Deleted while reserved, and its file comes all the same: paused with that reason, and it keeps its place.
  const {uploads, put, view, send}=await setup(t)
  await uploads.begin(channel, await reservation())
  await put({table:'notes', id:'note-1', value:gone()}, reserveRow(view, {reason:'note_deleted'}))
  assert.equal((await uploads.begin(channel, await take())).state, 'paused')
  assert.equal((await uploads.status(channel, {upload:'upload-1'})).reason, 'note_deleted')
  await put({table:'notes', id:'note-1', value:textOf({revision:3})})
  assert.deepEqual(await uploads.choose(channel, {upload:'upload-1', choice:'restore'}), {ok:true, state:'open'})
  await send([0,1,2])
  await uploads.finish(channel, {upload:'upload-1'})
  assert.equal(view.row('media','file-1').body.anchor, 6)
})

// One file of one piece, from begin to finish.
async function whole (uploads, id, bytes, mime, x={}) {
  const given={upload:'upload-'+id, file:'file-'+id, note:'note-1', name:id, mime, size:bytes.length, raw:await raw(bytes),
    pieces:1, anchor:null, sound:true, duration:1, block:null, ...x}
  assert.equal((await uploads.begin(channel, given)).ok, true, id)
  assert.equal((await uploads.piece(channel, {upload:given.upload, index:0, bytes})).ok, true, id)
  return uploads.finish(channel, {upload:given.upload})
}
const ascii=text=>Buffer.from(text, 'latin1')
const heads={
  webm:[Buffer.concat([webmHead, Buffer.alloc(20)]), 'audio/webm'],
  mp4:[Buffer.concat([Buffer.from([0,0,0,24]), ascii('ftypM4A '), Buffer.alloc(12), ascii('more')]), 'audio/mp4'],
  wav:[Buffer.concat([ascii('RIFF'), Buffer.alloc(4), ascii('WAVEfmt '), Buffer.alloc(32)]), 'audio/wav'],
  ogg:[Buffer.concat([ascii('OggS'), Buffer.alloc(22), Buffer.from([1,3]), ascii('abc')]), 'audio/ogg'],
  flac:[Buffer.concat([ascii('fLaC'), Buffer.alloc(38)]), 'audio/flac'],
  mpeg:[Buffer.from([0xff,0xfb,0x90,0x00,0,0,0,0,0,0]), 'audio/mpeg']
}

test('a WebM, an MP4, a WAV and an Ogg head pass. A cut or a wrong one: unreadable_media, the pieces stay, and it can go in as a plain file', async t=>{
  const {dir, uploads, put, view}=await setup(t)
  for(const [id, [bytes, mime]] of Object.entries(heads)){
    assert.equal((await whole(uploads, id, bytes, mime)).ok, true, id)
    assert.equal(view.row('media','file-'+id).body.kind, 'audio', id)
  }
  const bad={
    'cut-webm':[webmHead.subarray(0, 20), 'audio/webm'],
    'cut-mp4':[heads.mp4[0].subarray(0, 16), 'video/mp4'],
    'cut-wav':[heads.wav[0].subarray(0, 12), 'audio/wav'],
    'cut-ogg':[heads.ogg[0].subarray(0, 29), 'audio/ogg'],
    'wrong-webm':[heads.wav[0], 'video/webm'],
    'wrong-mp4':[heads.ogg[0], 'audio/mp4'],
    'an-image':[Buffer.from('89504e470d0a1a0a00000000', 'hex'), 'audio/webm']
  }
  for(const [id, [bytes, mime]] of Object.entries(bad)){
    const upload='upload-'+id
    assert.deepEqual(await whole(uploads, id, bytes, mime), {ok:false, code:'invalid_input'}, id)
    const status=await uploads.status(channel, {upload})
    assert.deepEqual(status, {ok:true, state:'paused', reason:'unreadable_media', got:[await raw(bytes)]}, id)
    assert.ok(!view.row('media','file-'+id), id)
    assert.equal(existsSync(join(dir, 'chunks', 'file-'+id, '0')), true, id)
    assert.deepEqual(await uploads.choose(channel, {upload, choice:'attach', note:'note-1'}), {ok:true, state:'open'}, id)
    assert.equal((await uploads.finish(channel, {upload})).ok, true, id)
    const {body}=view.row('media','file-'+id)
    assert.deepEqual([body.kind, body.type, body.sound, body.duration, body.speech??null],
      ['file', 'application/octet-stream', null, null, null], id)
    // The note has room for ten, and there are more heads here.
    await put({table:'notes', id:'note-1', value:noteRow('note-1')})
  }
})

test('two reserved blocks in one note', async t=>{
  const {uploads, put, view, send}=await setup(t)
  const second={upload:'upload-2', file:'file-2', block:'block-2', anchor:13}
  await uploads.begin(channel, await reservation())
  await uploads.begin(channel, {...await reservation(), ...second})
  await uploads.begin(channel, {...await take(), ...second})
  await send([0,1,2], 'upload-2')
  await uploads.finish(channel, {upload:'upload-2'})
  assert.equal(view.row('uploads','upload-1').state, 'reserved')
  await uploads.begin(channel, await take())
  await send([0,1,2])
  await uploads.finish(channel, {upload:'upload-1'})
  assert.deepEqual(view.row('notes','note-1').body.files, ['file-2','file-1'])
  assert.deepEqual(['file-1','file-2'].map(id=>view.row('media',id).body).map(({block, anchor})=>[block, anchor]),
    [['block-1',6], ['block-2',13]])
})

test('the eleventh file of a note, reserved ones counted, and a sum above 256 MiB are invalid_input, and nothing is written', async t=>{
  const {dir, uploads, put, view}=await setup(t)
  const refusedUnwritten=async call=>{
    const before=stored(dir)
    assert.deepEqual(await call(), {ok:false, code:'invalid_input'})
    assert.equal(stored(dir), before)
  }
  const nth=async (i, x)=>({...await request(), upload:'upload-'+i, file:'file-'+i, ...x})
  // Four that are joined, three reserved, two open and one paused.
  await put({table:'notes', id:'note-1', value:textOf({body:{files:['a','b','c','d']}})}, {table:'notes', id:'note-2', value:noteRow('note-2')})
  for(let i=5; i<=7; i++) assert.equal((await uploads.begin(channel, await nth(i, {size:null, raw:null, pieces:null}))).ok, true)
  for(let i=8; i<=10; i++) assert.equal((await uploads.begin(channel, await nth(i))).ok, true)
  await put({table:'uploads', id:'upload-10', value:{...view.row('uploads','upload-10'), state:'paused', reason:'unreadable_media'}})
  await refusedUnwritten(async()=>uploads.begin(channel, await nth(11)))
  await refusedUnwritten(async()=>uploads.begin(channel, await nth(11, {size:null, raw:null, pieces:null})))
  assert.equal((await uploads.begin(channel, await nth(11, {note:'note-2'}))).ok, true)
  await refusedUnwritten(()=>uploads.choose(channel, {upload:'upload-11', choice:'attach', note:'note-1'}))
  // One that stands goes on.
  assert.equal((await uploads.begin(channel, await nth(5))).state, 'open')

  // Room for exactly one more recording: files, transcripts and unfinished uploads count.
  const held=view.rows('uploads').reduce((sum, row)=>sum+(row.size??0), 0)
  const transcript='abc'
  await put(mediaRow('old', {type:'audio/webm', transcript, sha:'0'.repeat(64),
    size:256*1024*1024-held-Buffer.byteLength(transcript)-recording.length}))
  await uploads.begin(channel, await nth(12, {note:'note-2', size:null, raw:null, pieces:null}))
  await refusedUnwritten(async()=>uploads.begin(channel, await nth(13, {note:'note-2', size:recording.length+1})))
  await refusedUnwritten(async()=>uploads.begin(channel, await nth(12, {note:'note-2', size:recording.length+1})))
  assert.equal((await uploads.begin(channel, await nth(12, {note:'note-2'}))).state, 'open')
  await refusedUnwritten(async()=>uploads.begin(channel, await nth(14, {note:'note-2', size:1, pieces:1})))
})

test('finish of a recording has speech queued in its one append, a silent one none, a plain file null. onFinish is called once, and a listener that throws changes no answer', async t=>{
  const {dir, uploads, view}=await setup(t)
  const heard=[]
  uploads.onFinish(()=>{ throw new Error('listener') })
  uploads.onFinish(async()=>{ throw new Error('listener') })
  const off=uploads.onFinish(given=>heard.push(given))
  const speech=state=>({source:'engine', engine:null, language:null, key:null, state, segments:[], sha:null, proposal:null})
  const [bytes, mime]=heads.webm
  const given={upload:'upload-a', file:'file-a', note:'note-1', name:'a', mime, size:bytes.length, raw:await raw(bytes), pieces:1,
    anchor:null, sound:true, duration:1, block:null}
  await uploads.begin(channel, given)
  await uploads.piece(channel, {upload:'upload-a', index:0, bytes})
  const lines=stored(dir).split('\n').length
  const answered=await uploads.finish(channel, {upload:'upload-a'})
  assert.equal(answered.ok, true)
  const added=stored(dir).split('\n').slice(lines-1, -1)
  assert.equal(added.length, 1)
  assert.deepEqual(JSON.parse(added[0]).changes.find(change=>change.table==='media').value.body.speech, speech('queued'))
  assert.deepEqual(await uploads.finish(channel, {upload:'upload-a'}), answered)
  assert.deepEqual(heard, [{file:'file-a', note:'note-1', account}])

  await whole(uploads, 'silent', bytes, mime, {sound:false})
  assert.deepEqual(view.row('media','file-silent').body.speech, speech('none'))
  off()
  await whole(uploads, 'plain', bytes, mime, {sound:null, duration:null})
  assert.equal(view.row('media','file-plain').body.speech??null, null)
  assert.equal(heard.length, 2)
})

test('a channel with local true needs no row of replicas and meets every other rule. The media row of a withheld note is withheld', async t=>{
  const {uploads, put, view}=await setup(t)
  const local={device:'phone-1', account, workspace, local:true}
  await put({table:'notes', id:'note-1', value:noteRow('note-1', {withheld:true})})
  assert.deepEqual(await uploads.begin({...local, local:false}, await request()), {ok:false, code:'not_connected'})
  assert.deepEqual(await uploads.begin({...local, account:'acct-2'}, await request()), {ok:false, code:'not_found'})
  assert.deepEqual(await uploads.begin({...local, workspace:'ws-2'}, await request()), {ok:false, code:'not_found'})
  assert.equal((await uploads.begin(local, await request())).ok, true)
  assert.deepEqual(await uploads.begin(local, {...await request(), upload:'upload-2'}), {ok:false, code:'key_reused'})
  for(const index of [0,1,2])
    assert.equal((await uploads.piece(local, {upload:'upload-1', index, bytes:pieceOf(recording, index)})).ok, true)
  assert.equal((await uploads.finish(local, {upload:'upload-1'})).ok, true)
  assert.equal(view.row('media','file-1').withheld, true)
  assert.equal(view.row('edits','upload.upload-1').device, 'phone-1')
})

test('begin takes sound as a boolean, duration as a number that is not negative and block as an ID, each or null', async t=>{
  const {uploads, view}=await setup(t)
  for(const x of [{sound:'true'}, {sound:1}, {duration:-1}, {duration:'4'}, {duration:Infinity}, {block:'a b'}, {block:7},
    {size:null}, {raw:null}, {pieces:null}])
    assert.deepEqual(await uploads.begin(channel, {...await take(), ...x}), {ok:false, code:'invalid_input'}, JSON.stringify(x))
  assert.deepEqual(view.rows('uploads'), [])
})

test('the limits of ten files and 256 MiB are those of hub/note-files.js and hub/files.js', async()=>{
  await import('../hub/core.js')
  assert.equal(own.maxAccount, (await import('../hub/files.js')).maxAccount)
  assert.equal(own.maxFiles, (await import('../hub/note-files.js')).noteFileLimits.maxFiles)
})

test('one piece of a finished file is read without reading the others a second time', async t=>{
  const dir=await folder(t)
  let opened=0
  const {journal, uploads}=host(dir, {hookedKeys:{...keys, at:version=>{ opened++; return keys.at(version) }}})
  t.after(()=>journal.close())
  await uploads.begin(channel, await request())
  for(const index of [0,1,2]) await uploads.piece(channel, {upload:'upload-1', index, bytes:pieceOf(recording, index)})
  await uploads.finish(channel, {upload:'upload-1'})
  await uploads.pieces('file-1')
  opened=0
  assert.deepEqual(Buffer.from(await (await uploads.pieces('file-1')).read(1)), pieceOf(recording, 1))
  assert.equal(opened, 1)
})

test('a file with sound true whose type is not one of the known sound or video types is a plain file: kind file, sound and duration null, no key speech, and nothing is queued for it', async t=>{
  const {uploads, view}=await setup(t)
  const image=Buffer.from('89504e470d0a1a0a00000000', 'hex')
  const given={aac:[Buffer.from([0xff,0xf1,0x50,0x80,0,0,0,0]), 'audio/aac', 'file'], png:[image, 'image/png', 'image']}
  for(const [id, [bytes, mime, kind]] of Object.entries(given)){
    assert.equal((await whole(uploads, id, bytes, mime, {block:'block-'+id, anchor:6})).ok, true, id)
    const {body}=view.row('media','file-'+id)
    assert.deepEqual([body.kind, body.sound, body.duration, 'speech' in body, body.block, body.anchor],
      [kind, null, null, false, 'block-'+id, 6], id)
  }
  await whole(uploads, 'webm', ...heads.webm)
  const {body}=view.row('media','file-webm')
  assert.deepEqual([body.sound, body.duration, body.speech.state], [true, 1, 'queued'])
})

test('an upload finished in a member\'s notebook is read and edited by that member\'s workspace, and not by the owner\'s', async t=>{
  const {dir, journal, put, view}=await setup(t)
  const member='acct-2', clock={now:()=>5000}
  await put({table:'notes', id:'note-m', value:noteRow('note-m', {account:member, author:{kind:'member', id:member, label:'none'}})})
  const uploads=own.createUploads({journal, clock, workspace, account:member, folder:dir, keys, member:true})
  const local={device:'phone-m', account:member, workspace, local:true}
  const [bytes, mime]=heads.webm
  await uploads.begin(local, {upload:'upload-m', file:'file-m', note:'note-m', name:'m', mime, size:bytes.length,
    raw:await raw(bytes), pieces:1, anchor:null, sound:true, duration:1, block:null})
  await uploads.piece(local, {upload:'upload-m', index:0, bytes})
  assert.equal((await uploads.finish(local, {upload:'upload-m'})).ok, true)
  assert.deepEqual(view.row('media','file-m').author, {kind:'member', id:member, label:'none'})

  let ids=0
  const shared={journal, clock, newId:()=>'new-'+(++ids), workspace, keys}
  const theirs=createWorkspace({...shared, account:member, member:true})
  const owners=createWorkspace({...shared, account})
  const read=async (notebook, of, name)=>{
    await notebook.enrol({device:name, publicKey:(await deviceKeys()).publicKey, via:'direct'})
    const answer=await notebook.feed({device:name, account:of, workspace}, {cursor:0, line:null})
    return answer.rows.filter(row=>row.table==='media').map(row=>row.id)
  }
  assert.deepEqual(await read(theirs, member, 'device-m'), ['file-m'])
  assert.deepEqual(await read(owners, account, 'device-o'), [])
  const rename=(notebook, of)=>notebook.submitLocal({account:of, device:'phone', operation:'rename-'+of, kind:'media', id:'file-m',
    base:1, change:{op:'edit', fields:{name:'renamed'}}, on:{name:'m'}})
  assert.deepEqual(await rename(owners, account), {ok:false, code:'not_found'})
  assert.equal((await rename(theirs, member)).outcome, 'applied')
})

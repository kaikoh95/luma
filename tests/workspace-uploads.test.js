import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { raw, seal } from '../web/workspace-crypto.js'
import * as own from '../hub/workspace-uploads.js'
import { CHUNK, account, channel, host, keys, noteRow, pieceOf, recording, replicaRow, request, seedChanges, workspace }
  from './simulator/upload-child.js'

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
function run (dir, point) {
  return new Promise((resolve, reject)=>{
    const proc=spawn(process.execPath, [child, dir, ...point ? [point] : []], {stdio:['ignore','pipe','pipe']})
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

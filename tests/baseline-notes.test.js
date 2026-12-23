import assert from 'node:assert/strict'
import test from 'node:test'
import {validateOutput,modules} from './baseline/record.js'
import {noteFixtureNames,noteFixture} from './baseline/note-fixtures.js'
import {fitsNoteDocument,longNoteSource,noteWireBytes} from '../web/note-lines.js'
import {attemptsOfCells,cases,expectedText,isSaveRequest,onlyTheSave,judgeSave,plan,savesFrom,typingRows,typingSeries} from './baseline/notes.js'

const saving='Saving…'
const labels=[{at:0,text:'Saved'},{at:100,text:'Unsaved'},{at:200,text:saving},{at:500,text:'Saved'},
  {at:700,text:'Unsaved'},{at:800,text:saving},{at:900,text:'Unsaved · Try saving again',error:true}]

test('a save lasts from the label Saving to the next label',()=>{
  assert.deepEqual(savesFrom(labels),[{start:200,end:500,text:'Saved',failed:false},
    {start:800,end:900,text:'Unsaved · Try saving again',failed:true}])
  assert.deepEqual(savesFrom([{at:1,text:saving}]),[{start:1,end:Infinity,text:'',failed:false}])
})

const key=(down,took=10,handler=2)=>({down,painted:took===null?null:down+took,handler})

test('a key during a save and a key during a state read get their labels, and no warm-up key is in a series',()=>{
  const keys=[key(210),key(1000),key(250),key(600),key(495),key(1100,null)]
  const {rows,drops,discarded}=typingRows(keys,{saves:savesFrom(labels),polls:[{start:590,end:620},{start:498,end:499}],warmup:2})
  assert.equal(discarded,2)
  assert.equal(drops,1)
  assert.deepEqual(rows.map(row=>[row.save,row.poll]),[[true,false],[false,true],[true,false]])
  // A save wins: a long upload can itself be reported as a state read.
  assert.deepEqual(rows.map(row=>row.save && row.poll),[false,false,false])
})

const base={case:'typing-middle',surface:'desktop-web',profile:'none',fixture:{name:'note-1k',store:'small',
  sizes:{characters:1000,lines:8,stateBytesStart:1,stateBytesEnd:2}},outcome:'complete'}

test('every overlap series is there, also with no key in it, and the output is in the format',()=>{
  const rows=[{paint:10,handler:2,save:false,poll:false},{paint:20,handler:3,save:true,poll:true}]
  const series=typingSeries(base,rows,{drops:1,discarded:20})
  const of=(measure,overlap)=>series.find(s=>s.measure===measure && s.overlap===overlap)
  assert.deepEqual(of('key-to-paint-ms','none').samples,[10])
  assert.deepEqual(of('key-to-paint-ms','poll').samples,[20])
  assert.deepEqual(of('key-to-paint-ms','save').samples,[20])
  assert.deepEqual(of('key-to-paint-ms','any').samples,[10,20])
  assert.equal(of('key-to-paint-ms','any').harnessDrops,1)
  assert.equal(of('key-to-paint-ms','any').attempts,3)
  assert.deepEqual(of('key-handler-ms','any').samples,[2,3])
  const empty=typingSeries(base,[],{discarded:20})
  assert.equal(empty.length,8)
  validateOutput({series,missing:[],findings:[],stages:[]})
  validateOutput({series:empty,missing:[],findings:[],stages:[]})
})

test('a save counts only when noteText equals the typed text, and a refused one is counted',()=>{
  const sound={failed:false,timedOut:false,refused:0,noteText:'ab',expected:'ab'}
  assert.equal(judgeSave(sound),'sample')
  assert.equal(judgeSave({...sound,noteText:'a'}),'overLimit')
  assert.equal(judgeSave({...sound,timedOut:true}),'overLimit')
  assert.equal(judgeSave({...sound,failed:true,noteText:'a'}),'refused')
  assert.equal(judgeSave({...sound,refused:1}),'refused')
})

test('the desktop save is its own request, not the list read that follows a state read',()=>{
  const post=data=>({method:'POST',path:'/v1/organizer',body:JSON.stringify(data)})
  assert.equal(isSaveRequest(post({op:'edit',kind:'notes',text:'a'})),true)
  assert.equal(isSaveRequest(post({op:'create',kind:'notes',text:'a'})),true)
  assert.equal(isSaveRequest(post({op:'list',notePage:0})),false)
  assert.equal(isSaveRequest(post({op:'draft',id:'x'})),false)
  assert.equal(isSaveRequest({method:'GET',path:'/v1/state',body:null}),false)
})

test('a portal window holds only the save when it is one sign-in read and one relay request',()=>{
  const session={method:'GET',path:'/api/session'},relay={method:'POST',path:'/api/tasks'}
  assert.equal(onlyTheSave([session,relay]),true)
  assert.equal(onlyTheSave([session,relay,session,relay]),false)
  assert.equal(onlyTheSave([session,relay,session]),false)
  assert.equal(onlyTheSave([session,relay,{method:'GET',path:'/inter.woff2'}]),false)
  assert.equal(onlyTheSave([]),false)
})

test('the expected text follows the keys at the caret',()=>{
  assert.equal(expectedText('abcd',2,['x','y']),'abxycd')
  assert.equal(expectedText('abcd',2,['Enter']),'ab\ncd')
  assert.equal(expectedText('abcd',2,['Backspace','Backspace']),'cd')
  assert.equal(expectedText('abcd',0,[]),'abcd')
})

test('the plan holds the cells of the task and only the cases of the contract',()=>{
  assert.deepEqual([...cases].sort(),[...modules['notes.js'].cases].sort())
  const cells=plan()
  const has=(name,surface,profile,fixture,store='small')=>cells.some(cell=>cell.case===name && cell.surface===surface &&
    cell.profile===profile && cell.fixture===fixture && cell.store===store)
  for(const surface of ['desktop-web','portal-web']){
    for(const fixture of ['note-1k','note-133k','note-266k'])
      for(const name of ['typing-start','typing-middle','typing-end']) assert.ok(has(name,surface,'none',fixture))
    for(const fixture of ['paragraph-100k','note-mixed']) assert.ok(has('typing-middle',surface,'none',fixture))
    for(const name of ['enter-middle','backspace-middle','typing-in-save']) assert.ok(has(name,surface,'none','note-266k'))
    for(const fixture of ['note-1k','note-266k']){
      for(const name of ['save-auto','save-shortcut']) assert.ok(has(name,surface,'none',fixture))
      assert.ok(has('save-shortcut',surface,'none',fixture,'large'))
    }
  }
  for(const fixture of ['note-1k','note-266k']){
    assert.ok(has('typing-middle','portal-web','slow-mobile',fixture))
    for(const profile of ['constrained','slow-mobile']){
      assert.ok(has('save-shortcut','portal-web',profile,fixture))
      assert.ok(!has('save-auto','portal-web',profile,fixture))
    }
  }
  assert.ok(has('typing-in-save','portal-web','constrained','note-266k'))
  assert.equal(cells.length,new Set(cells.map(cell=>JSON.stringify(cell))).size)
  assert.equal(attemptsOfCells({keys:200,saves:50},{case:'typing-in-save',profile:'none'}),40)
  assert.equal(attemptsOfCells({keys:10,saves:3},{case:'typing-in-save',profile:'none'}),10)
  assert.equal(attemptsOfCells({keys:200,saves:50},{case:'typing-in-save',profile:'constrained'}),200)
  assert.equal(attemptsOfCells({keys:200,saves:50},{case:'save-auto',profile:'none'}),50)
})

const lengths={'note-1k':1000,'note-133k':132911,'note-266k':265822,'paragraph-100k':100000}
const plain=Object.keys(lengths)
const uploadBytes=32768
const normal=text=>text.replace(/\r\n?/g,'\n')
const lineAt=(text,offset)=>text.slice(text.lastIndexOf('\n',offset-1)+1,(text+'\n').indexOf('\n',offset))

test('the fixtures are named in order and unknown names are refused',()=>{
  assert.deepEqual(noteFixtureNames,['note-1k','note-133k','note-266k','paragraph-100k','note-mixed'])
  assert.throws(()=>noteFixture('note-2k'))
})

test('each fixture has its stated size, fits one note and is the same on a second call',()=>{
  for(const name of noteFixtureNames){
    const fixture=noteFixture(name)
    assert.equal(fixture.name,name)
    if(lengths[name]) assert.equal(fixture.text.length,lengths[name],name)
    assert.equal(fixture.characters,fixture.text.length,name)
    assert.equal(fixture.lines,fixture.text.split(/\r\n?|\n/).length,name)
    assert.equal(fixture.recording,name==='note-mixed',name)
    assert.equal(fitsNoteDocument(fixture.text),true,name)
    assert.deepEqual(noteFixture(name),fixture,name)
  }
})

test('the long pair doubles in characters and in lines',()=>{
  const half=noteFixture('note-133k'),full=noteFixture('note-266k')
  assert.equal(full.text,half.text+'\n'+half.text.slice(0,-1))
  assert.equal(full.characters,half.characters*2)
  assert.equal(full.lines,half.lines*2)
})

test('the fixtures fall on both sides of the upload size and the long-note limit',()=>{
  assert.ok(noteWireBytes(noteFixture('note-1k').text)<16000)
  assert.ok(noteWireBytes(noteFixture('note-133k').text)>uploadBytes)
  assert.equal(longNoteSource(noteFixture('note-1k').text),false)
  assert.equal(longNoteSource(noteFixture('note-mixed').text),false)
  for(const name of ['note-133k','note-266k','paragraph-100k']) assert.equal(longNoteSource(noteFixture(name).text),true,name)
})

test('the plain fixtures are prose only, one paragraph a line',()=>{
  for(const name of plain){
    const {text,lines}=noteFixture(name)
    assert.match(text,/^[A-Za-z .\n]+$/,name)
    for(const line of text.split('\n')) assert.match(line,/^[A-Z](.*[a-z.])?$/,name)
    assert.doesNotMatch(text,/  /,name)
    if(name==='paragraph-100k') assert.equal(lines,1)
    else for(const line of text.split('\n')) assert.ok(line.length>=79 && line.length<=300,name+' line of '+line.length)
  }
})

test('middle is the end of a plain line near the middle',()=>{
  for(const name of noteFixtureNames){
    const {text,middle}=noteFixture(name),source=normal(text)
    if(name==='paragraph-100k'){
      assert.equal(middle,50000)
      continue
    }
    assert.ok(source[middle]==='\n',name)
    assert.match(lineAt(source,middle),/^[A-Z][A-Za-z .]*\.$/,name)
    assert.ok(Math.abs(middle-source.length/2)<source.length*0.1+300,name)
  }
})

test('the mixed note holds diagrams, lists, a code fence, Unicode and both line endings',()=>{
  const {text,characters,middle}=noteFixture('note-mixed'),source=normal(text)
  assert.ok(characters>18000 && characters<22000,String(characters))
  assert.equal(source.match(/^```luma-diagram\ncanvas 960 600\n(?:[A-Z] human \d+ \d+ \d+ \d+ "[^"\n]+"\n)+```$/gm)?.length,2)
  for(const pattern of [/^- [A-Za-z]/m,/^1\. /m,/^- \[ \] /m,/^- \[x\] /m,/^```js$/m,/é/,/[一-鿿]/,/\p{Extended_Pictographic}/u])
    assert.match(source,pattern)
  assert.match(text,/\r\n/)
  assert.match(text,/(?<!\r)\n/)
  assert.doesNotMatch(text,/\r(?!\n)/)
  const before=source.slice(0,middle).split('\n')
  assert.equal(before.filter(line=>line.startsWith('```')).length%2,0)
})

// Every committed baseline record, in every results folder, is valid and holds nothing private, and the records of one
// folder can stand side by side. The repository is public, so this is what stops a record from carrying more than
// record.js lists.
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {hostname,tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {attempts,fixedMissing,serialise,validate} from './baseline/record.js'
import {profiles} from './baseline/profiles.js'

const results=fileURLToPath(new URL('baseline/results',import.meta.url))

// The format allows listed strings only. This reads the raw text too, so a record that was edited by hand and no
// longer fits the format still cannot carry a path, an address or this machine's name unnoticed.
const privateText=[[/\/(Users|home)\//,'a home folder path'],[/[\w.+-]+@[\w-]+\.[a-z]{2,}/i,'an email address']]
const host=hostname().replace(/\.local$/,'')

const shared={commit:record=>record.build.commit,machine:record=>record.machine,browser:record=>record.runtime.browser,
  profiles:record=>record.profiles}

// What a step's exit keeps beside the passes, named by what it is. The form of each is the business of the file that
// writes and reads it.
const namedRecords=['crash.json','exit.json','flush.json','proof.json','step.json']

// The problems of the record files under root, one line each. A folder of root holds one step's passes and named
// records. A line names a file and what is wrong with it, never a value of it.
function problemsIn(root){
  const problems=[]
  for(const step of existsSync(root)?readdirSync(root):[]){
    let first
    for(const name of readdirSync(join(root,step)).sort()){
      const say=words=>problems.push(step+'/'+name+' '+words)
      const text=readFileSync(join(root,step,name),'utf8')
      for(const [shape,what] of privateText) if(shape.test(text)) say('holds '+what)
      // A short host name would be found inside ordinary words.
      if(host.length>3 && text.includes(host)) say('holds the name of this machine')
      if(namedRecords.includes(name)){
        try{JSON.parse(text)}catch{say('is not JSON')}
        continue
      }
      const [,commit,pass]=/^([0-9a-f]{40})-([1-9]\d*)\.json$/.exec(name)??[]
      if(!commit){say('is not named <commit>-<pass>.json');continue}
      let record
      try{record=JSON.parse(text)}catch{say('is not JSON');continue}
      try{validate(record)}catch{say('is not a valid record');continue}
      if(text!==serialise(record)) say('is not laid out the way run.js writes a record')
      if(record.build.commit!==commit || record.run.pass!==Number(pass)) say('holds a record that does not fit its name')
      first??=record
      for(const [what,read] of Object.entries(shared))
        if(JSON.stringify(read(record))!==JSON.stringify(read(first))) say('differs from the first of its folder in '+what)
    }
  }
  return problems
}

// ---- the check itself, on made-up folders ---------------------------------------------------------------------------

const commit='a'.repeat(40),other='b'.repeat(40)
const browser={name:'chromium',version:'160.0.8195.19',headless:true}
const made=(pass,change=()=>{})=>{
  const record={version:1,build:{commit,clean:true,app:'0.6.76',assets:'c'.repeat(16),harness:'d'.repeat(64)},
    machine:{chip:'Apple M4',memoryGB:16,os:'macOS 26.0',power:'mains',lowPower:false},
    runtime:{node:'26.13.0',browser},
    run:{date:'2026-12-24T00:00:0'+pass+'.000Z',pass,attempts:attempts.pass,loadBefore:[1,1,1],loadAfter:[1,1,1]},
    profiles:structuredClone(profiles),series:[],missing:[...fixedMissing],findings:[],
    stages:[{surface:'desktop-web',profile:'none',standIn:null,browser,control:null,clockErrorMs:0,
      page:{requests:0,refused:0},coordinator:{requests:0,refused:0}}]}
  change(record)
  return record
}
function problemsOf(files){
  const root=mkdtempSync(join(tmpdir(),'luma-results-'))
  try{
    mkdirSync(join(root,'step-1'))
    for(const [name,text] of Object.entries(files)) writeFileSync(join(root,'step-1',name),text)
    return problemsIn(root)
  }finally{rmSync(root,{recursive:true,force:true})}
}
const named=pass=>commit+'-'+pass+'.json'
const pair=change=>({[named(1)]:serialise(made(1)),[named(2)]:serialise(made(2,change))})
const says=(found,words)=>assert.ok(found.some(line=>line.includes(words)),'no problem says "'+words+'": '+found.join(' | '))

test('three good records of one commit pass',()=>{
  assert.deepEqual(problemsOf({[named(1)]:serialise(made(1)),[named(2)]:serialise(made(2)),[named(3)]:serialise(made(3))}),[])
})

test('a record that is not valid is named',()=>{
  says(problemsOf({[named(1)]:'not json'}),'is not JSON')
  says(problemsOf({[named(1)]:JSON.stringify({...made(1),extra:1})}),'is not a valid record')
  says(problemsOf({[named(1)]:JSON.stringify(made(1))}),'is not laid out')
})

test('a file is named for the commit and the pass of its record',()=>{
  says(problemsOf({'notes.txt':'x'}),'is not named')
  says(problemsOf({[named(2)]:serialise(made(1))}),'does not fit its name')
  says(problemsOf({[other+'-1.json']:serialise(made(1))}),'does not fit its name')
  says(problemsOf({[commit+'-0.json']:serialise(made(0))}),'is not named')
})

test('a named record stands beside the passes and is none of them',()=>{
  const passes={[named(1)]:serialise(made(1)),[named(2)]:serialise(made(2))}
  for(const name of ['crash.json','exit.json','flush.json','proof.json','step.json']){
    // a commit of its own, which would differ from the passes' if the record counted among them
    assert.deepEqual(problemsOf({...passes,[name]:JSON.stringify({build:{commit:other}})}),[],name)
    assert.deepEqual(problemsOf({[name]:'{}',...passes}),[],name)
  }
})

test('a named record holds no private text and is JSON',()=>{
  says(problemsOf({'proof.json':JSON.stringify({x:'/Users/someone/x'})}),'a home folder path')
  says(problemsOf({'exit.json':JSON.stringify({x:'someone@example.test'})}),'an email address')
  if(host.length>3) says(problemsOf({'step.json':JSON.stringify({x:host})}),'the name of this machine')
  says(problemsOf({'flush.json':'not json'}),'is not JSON')
  says(problemsOf({'notes.json':'{}'}),'is not named')
})

test('private text is named whatever the format says of the file',()=>{
  const carrying=text=>({[named(1)]:serialise(made(1)).replace('"version":1','"version":1,"x":"'+text+'"')})
  says(problemsOf(carrying('/Users/someone/x')),'a home folder path')
  says(problemsOf(carrying('someone@example.test')),'an email address')
  if(host.length>3) says(problemsOf(carrying(host)),'the name of this machine')
})

test('the records of one folder name one commit, machine, browser and profile set',()=>{
  const moved={[named(1)]:serialise(made(1)),[other+'-2.json']:serialise(made(2,record=>{record.build.commit=other}))}
  says(problemsOf(moved),'commit')
  says(problemsOf(pair(record=>{record.machine.memoryGB=32})),'machine')
  says(problemsOf(pair(record=>{
    const next={...browser,version:'161.0.8200.1'}
    record.runtime.browser=next
    record.stages[0].browser=next
  })),'browser')
  says(problemsOf(pair(record=>{record.profiles.constrained.rttMs=500})),'profiles')
})

test('the made-up records are ones the format accepts',()=>validate(made(1)))

// ---- the committed records ------------------------------------------------------------------------------------------

test('every committed record is valid, private-free and fits its folder',()=>{
  assert.deepEqual(problemsIn(results),[])
})

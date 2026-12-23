import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {parse,format,plain,replace,toToday,toInput,referenceMarker,universeReference,universeReferences,
  noteRevisions,referenceLabel,requestText,referencePrompt,promptLimit,expandReferences,markReferences,
  referenceReceipt,inspectReference,bindReferenceNavigation,referenceSource,markerTools} from '../web/references.js'

const version='A'.repeat(43)
const uuid='11111111-2222-3333-4444-555555555555'
const ref=more=>({v:1,kind:'note',workspace:'ws-1',id:'note-1',universe:null,revision:null,sub:null,label:'Atlas',...more})
// The markers of the two tests of today, and the other forms of the marker code.
const markers=['@Note[Atlas]','@Workflow[Brief]','@Machine[Desk PC]','@Note[Other]','@Goal[Ship it]',
  '@Schedule[Daily]','@Chat[Plan]','@Tool[Read text]','@Diagram[Release plan · Diagram 1]','@Beam[Beam]',
  '@Note[Atlas;v='+version+']','@Universe['+uuid+']','@Universe[system]',
  '@Universe['+uuid+';Release%20plan;Projects%20%C2%B7%20abcd1234]','@System']

test('every marker that tests/references.test.js and tests/workflows.test.js know is parsed, and format, parse and format again gives the same bytes',()=>{
  for(const marker of markers){
    const text='Review '+marker+' now.'
    const found=parse(text)
    assert.equal(found.length,1,marker)
    const [one]=found
    assert.equal(one.form,'today',marker)
    assert.equal(one.raw,marker)
    assert.equal(text.slice(one.start,one.end),one.raw)
    assert.equal(one.reference.workspace,null)
    const written=format(one.reference)
    const [again]=parse(written)
    assert.equal(again.form,'v1',marker)
    assert.deepEqual(again.reference,one.reference)
    assert.equal(format(again.reference),written)
    assert(written.length<=1200 && !/[\r\n]/.test(written))
  }
  const odd=ref({label:'a [b] \\ c](d) @Note[x] @System'})
  const [back]=parse(format(odd))
  assert.equal(parse(format(odd)).length,1)
  assert.deepEqual(back.reference,odd)
})

test('the reading of each old marker',()=>{
  const of=text=>parse(text)[0].reference
  assert.deepEqual(of('@Note[Atlas]'),ref({workspace:null,id:null}))
  assert.equal(of('@Workflow[Brief]').kind,'automation')
  assert.deepEqual([of('@Note[Atlas;v='+version+']').revision,of('@Note[Atlas;v='+version+']').label],['version:'+version,'Atlas'])
  assert.deepEqual([of('@Universe['+uuid+';Release%20plan;Projects]').kind,of('@Universe['+uuid+';Release%20plan;Projects]').id,
    of('@Universe['+uuid+';Release%20plan;Projects]').label],['universe-entry',uuid,'Release plan'])
  assert.equal(of('@System').id,'system')
  assert.deepEqual(parse('@Note[a] and @Universe[system] then @Chat[b]').map(x=>x.reference.kind),['note','universe-entry','chat'])
})

test('an unknown token stays in the text as it was',()=>{
  const later='[Atlas](luma:ref/2/abc)',broken='[Old \\[one\\]](luma:ref/1/!!)',plainText='@Widget[x] me@example.com @Atlas'
  const text=later+' '+broken+' '+plainText
  const found=parse(text)
  assert.deepEqual(found.map(x=>[x.form,x.reference,x.raw]),[['unknown',null,later],['unknown',null,broken]])
  assert.equal(plain(text),'Atlas Old [one] '+plainText)
  assert.equal(replace(text,found[0].start+1,ref()),text)
  assert.equal(parse('[x](https://example.com)').length,0)
  // A payload that decodes but is not a REFERENCE.
  const extra=Buffer.from('{"id":"a","kind":"note","revision":null,"sub":null,"universe":null,"v":1,"workspace":null,"url":"http://127.0.0.1"}').toString('base64url')
  assert.equal(parse('[x](luma:ref/1/'+extra+')')[0].form,'unknown')
})

test('a REFERENCE holds no address and no key',()=>{
  const written=format(ref())
  const payload=JSON.parse(Buffer.from(/luma:ref\/1\/([\w-]+)/.exec(written)[1],'base64url'))
  assert.deepEqual(Object.keys(payload),['id','kind','revision','sub','universe','v','workspace'])
  for(const bad of [{url:'http://127.0.0.1:9043'},{token:'x'}])
    assert.throws(()=>format({...ref(),...bad}))
  for(const bad of [{id:'http://127.0.0.1/a'},{workspace:'a b'},{revision:0},{revision:'version:short'},{kind:'note2'},
    {label:'x'.repeat(201)},{sub:'x\ny'}]) assert.throws(()=>format(ref(bad)),undefined,JSON.stringify(bad))
})

test('plain and replace',()=>{
  const text='See @Note[Atlas] and '+format(ref({label:'Brief'}))+'.'
  assert.equal(plain(text),'See Atlas and Brief.')
  const [first,second]=parse(text)
  assert.equal(replace(text,first.start,ref({id:'n2'})),'See '+format(ref({id:'n2'}))+' and '+second.raw+'.')
})

test('toToday says what the old form can say',()=>{
  const item={title:'Atlas'}
  assert.equal(toToday(ref(),item),'@Note[Atlas]')
  assert.equal(toToday(ref({revision:'version:'+version}),item),'@Note[Atlas;v='+version+']')
  assert.equal(toToday(ref({kind:'automation'}),{title:'Brief [1]'}),'@Workflow[Brief (1)]')
  assert.equal(toToday(ref({kind:'universe-entry',id:uuid}),null),'@Universe['+uuid+']')
  assert.equal(toToday(ref({kind:'universe-entry',id:'system'}),null),'@Universe[system]')
  assert.equal(toToday(ref({kind:'universe-entry',id:uuid}),{title:'A b',universe:'Projects',reference:ref()}),
    '@Universe['+uuid+';A%20b;Projects]')
  for(const cannot of [ref({revision:3}),ref({sub:'b1'}),ref({kind:'media'}),ref({kind:'universe-entry',id:'e1'})])
    assert.equal(toToday(cannot,item),null)
})

test('toInput pins what the resolver showed',()=>{
  const at={reference:ref({revision:4}),note:null}
  assert.deepEqual(toInput(ref(),at),{kind:'note',id:'note-1',revision:4})
  assert.deepEqual(toInput(ref({kind:'diagram',id:'d1'}),{reference:ref({kind:'diagram',id:'d1',revision:2}),note:'n9'}),
    {kind:'note',id:'n9',revision:2})
  for(const kind of ['universe','schedule','goal','machine','tool','beam'])
    assert.equal(toInput(ref({kind}),at),null,kind)
})

test('the moved marker code works without a page, and draws with what it is given',async t=>{
  class Node{
    constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.listeners={};this.own=''}
    get textContent(){return this.children.length?this.children.map(c=>typeof c==='string'?c:c.textContent).join(''):this.own}
    set textContent(value){this.own=String(value);this.children=[]}
    get childElementCount(){return this.children.filter(c=>typeof c!=='string').length}
    get lastChild(){return this.children.at(-1)}
    append(...more){if(!this.children.length && this.own){this.children.push(this.own);this.own=''}this.children.push(...more)}
    replaceChildren(...more){this.own='';this.children=more}
    showModal(){this.open=true}
    remove(){}
  }
  const listeners={}
  globalThis.document={createElement:tag=>new Node(tag),addEventListener:(name,fn)=>{listeners[name]=fn},
    body:new Node('body'),querySelectorAll:()=>[]}
  globalThis.window={LumaModal:{header(){}},dispatchEvent(){}}
  globalThis.location=new URL('https://luma.test/workspace')
  t.after(()=>{delete globalThis.document;delete globalThis.window;delete globalThis.location})
  const drawn=[]
  markerTools({workflowPlan:()=>({route:[{label:'Step'}]}),showDrawings:async node=>{drawn.push(node)}})
  const node=new Node('p')
  node.textContent=expandReferences('Use @Note[Atlas]',new Map([['@Note[Atlas]',{kind:'Note',id:'n',name:'Atlas',text:'Body'}]]))
  assert(referencePrompt(node.textContent))
  assert.equal(requestText(node.textContent),'Use @Note[Atlas]')
  assert.equal(promptLimit('Use'),2000)
  referenceReceipt(node)
  assert.equal(drawn.length,1)
  const marked=new Node('p')
  marked.textContent='@Universe['+uuid+'] @Chat[b]'
  markReferences(marked)
  assert.equal(marked.childElementCount,2)
  bindReferenceNavigation(null)
  assert(listeners.click)
  const state={account:{id:'owner'},agent:{canConfigure:true},self:'me',workflows:[{id:'w',name:'W',prompt:'Go',graph:{}}]}
  const source=referenceSource(()=>state,async()=>({notes:[{id:'n',text:'Atlas\nBody',version}]}),
    async()=>[{id:uuid,title:'T',universe:'U'}])
  assert(source().some(row=>row.kind==='Workflow' && row.text.includes('Step')))
  assert.equal((await source.notes('',new AbortController().signal))[0].name,'Atlas')
  assert.equal((await source.universe('t',new AbortController().signal))[0].kind,'Universe')
  for(const marker of ['@Universe['+uuid+']','@Note[Atlas]','@Chat[none]'])
    await inspectReference([...marker.matchAll(referenceMarker),...marker.matchAll(universeReference)][0],source)
  assert.deepEqual(universeReferences('@System'),['system'])
  assert.deepEqual(noteRevisions('@Note[A;v='+version+']'),[version])
  assert.equal(referenceLabel(['@Chat[b]','Chat','b']),'@b')
})

test('tests/references.test.js and tests/workflows.test.js pass unchanged against the moved functions',t=>{
  // web/workflows.js still holds its own copy until s5a-lists. A hook stands in for that change: every import of it
  // answers with today's module, and each name that web/references.js has comes from there.
  const root=fileURLToPath(new URL('..',import.meta.url))
  const dir=mkdtempSync(join(tmpdir(),'luma-ref-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const at=path=>JSON.stringify(pathToFileURL(join(root,path)).href)
  const shim=join(dir,'shim.mjs'),hook=join(dir,'hook.mjs'),check=join(dir,'check.mjs')
  writeFileSync(shim,`import {workflowPlan} from ${at('web/workflow-plan.js')}
import * as moved from ${at('web/references.js')}
export * from ${at('web/workflows.js')}
export {referenceMarker,universeReference,universeReferences,noteRevisions,referenceLabel,universeReferenceHref,
  referencePrompt,requestText,promptLimit,bindReferenceNavigation,referenceSource,referenceReceipt,expandReferences,
  markReferences,inspectReference} from ${at('web/references.js')}
moved.markerTools({workflowPlan,showDrawings:async()=>{}})
`)
  writeFileSync(hook,`import {registerHooks} from 'node:module'
const real=${at('web/workflows.js')},shim=${JSON.stringify(pathToFileURL(shim).href)}
registerHooks({resolve(spec,context,next){
  const found=next(spec,context)
  return found.url===real && context.parentURL!==shim?{...found,url:shim}:found
}})
`)
  writeFileSync(check,`const [a,b]=await Promise.all([import(${at('web/workflows.js')}),import(${at('web/references.js')})])
if(a.expandReferences!==b.expandReferences || a.referenceSource!==b.referenceSource) process.exit(3)
`)
  const env={...process.env}
  delete env.NODE_TEST_CONTEXT
  const run=args=>spawnSync(process.execPath,['--import',pathToFileURL(hook).href,...args],{cwd:root,env,encoding:'utf8',timeout:50000})
  assert.equal(run([check]).status,0,'the hook did not take effect')
  const result=run(['--test','--test-timeout=40000','tests/references.test.js','tests/workflows.test.js'])
  assert.equal(result.status,0,result.stdout+result.stderr)
})

test('web/references.js exports what the rest of web/workflows.js needs of it: markerTools, byRevision, token, diagramDevices, activeTokens and referenceDestination',async()=>{
  const moved=await import('../web/references.js')
  for(const name of ['markerTools','byRevision','token','diagramDevices','activeTokens','referenceDestination'])
    assert.equal(typeof moved[name],'function',name)
})

test('a name that begins with @ keeps it through its old marker',()=>{
  assert.equal(toToday(ref(),{title:'@Sam plan'}),'@Note[@Sam plan]')
  for(const marker of ['@Note[@Sam plan]','@Note[@Sam plan;v='+version+']','@Chat[@Sam plan]'])
    assert.equal(parse(marker)[0].reference.label,'@Sam plan',marker)
})

test('format cuts the label where the text would pass 1,200 characters, and never an ID',()=>{
  const long='i'.repeat(128)
  for(const label of ['['.repeat(200),'😀'.repeat(200),'a'.repeat(200)]){
    const whole=ref({workspace:long,id:long,universe:long,sub:'s'.repeat(128),label})
    const written=format(whole)
    assert(written.length<=1200)
    const [{reference}]=parse(written)
    assert.deepEqual({...reference,label:null},{...whole,label:null})
    assert(label.startsWith(reference.label))
    // Nothing is cut that would have fitted.
    if(reference.label!==label){
      const one=Array.from(label)[0]
      assert(written.length+(one==='['?2:one.length)>1200)
    }
  }
})

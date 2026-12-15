import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as yieldLoop} from 'node:timers/promises'
import {observe,readIntent,tmuxSnapshot} from '../hub/observations.js'

const record=(n,attached=n%2)=>'$'+n+'\t2\t'+attached+'\t'+(1712345600+n)
const coordinator={id:'mac',platform:'macos',name:'Studio'}
function fixture({rows=[record(0),record(1,3)],name=n=>'label-'+n,inventory,describe}={}){
  const sender={platform:'web',expiresAt:'2099-01-01T00:00:00Z',account:'owner'}
  const controller=new AbortController(),calls=[]
  const hub={identity:()=>({id:sender.account}),clipOwner:()=>sender,sessions:{signal:()=>controller.signal}}
  const run=async(bin,args,options)=>{
    calls.push({bin,args,shell:options.shell,timeout:options.timeout,maxBuffer:options.maxBuffer})
    if(args[0]==='list-sessions') return inventory?inventory():{stdout:rows.join('\n')+'\n'}
    const n=Number(args[3].slice(1,-1))
    return describe?describe(n):{stdout:rows[n]+'\t'+name(n)+'\n'}
  }
  const reader=options=>tmuxSnapshot({...options,run,installed:path=>path==='/usr/bin/tmux'})
  const ask=(message,device=coordinator,extras={})=>observe(hub,'browser',device,message,{readTmux:reader,...extras})
  return {ask,calls,sender,controller,hub}
}

test('explicit listing phrases work in both chat modes without treating terminal commands or quoted text as reads',()=>{
  for(const prompt of ['List tmux sessions','tmux ls','tmux list-sessions','Show my current tmux sessions',
    'Get the current tmux session list','Can you check what tmux sessions are running right now?',
    'Luma, please show me all terminal sessions on my Mac.','Which tmux sessions are open?',
    'Only show detached tmux sessions','Refresh the tmux list','Give me a list of my active terminal sessions',
    'Show all of my tmux sessions, please','What tmux sessions are running right now on the coordinator?',
    'List tmux sessions with their window counts and attachment status',
    'List attached and detached tmux sessions','Is tmux running?','What are the tmux sessions?',
    'What sessions are running in tmux?','List out current tmux sessions','Please check my tmux sessions and tell me their names',
    'List all current tmux sessions with names and status','Show me tmux session names and which ones are attached','What tmux sessions are there?','Check detached sessions in tmux'])
    assert.equal(readIntent(prompt),'tmux',prompt)
  for(const prompt of ['tmux','open tmux','tmux open','tmux ls --help','tmux attach','run tmux ls','tmux ls; echo hi',
    'show my tmux sessions and attach','kill terminal sessions','send keys to terminal','Read terminal output',
    'terminal ls','What’s in my terminal?','What is currently running in my tmux session?',
    'List tmux sessions on another host','list attached tmux sessions detached','list tmux sessions on Windows'])
    assert.equal(readIntent(prompt),'unsupported',prompt)
  for(const prompt of ['Note tmux ls','Explain how tmux works','What is tmux?','What is a terminal session?','Copy list terminal sessions',
    'Draft tmux documentation','Open Terminal','Show sessions','What sessions ran before?',
    'What is the tmux session?','What is an attached tmux session?','What are terminal sessions?'])
    assert.equal(readIntent(prompt),undefined,prompt)
})

test('counts and empty filters never request a name, even with multiple clients per session',async()=>{
  for(const [prompt,total,attached] of [
    ['How many tmux sessions are there?',2,1],['Count detached terminal sessions',1,0],
    ['Show me the number of attached tmux sessions',1,1],['How many terminal sessions are detached?',1,0],
    ['Do I have any attached tmux sessions?',1,1],['tmux session count',2,1],
    ['Tell me how many tmux sessions I have',2,1],['How many attached vs detached tmux sessions?',2,1]
  ]){
    const {ask,calls}=fixture()
    const result=await ask(prompt)
    assert.equal(result.failed,undefined,prompt)
    assert.equal(result.reply.split('\n')[0],total+' tmux session'+(total===1?'':'s')+' · '+attached+' attached',prompt)
    assert.match(result.reply,/Studio · Default server · \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/)
    assert.equal(calls.length,1,prompt)
    assert.doesNotMatch(JSON.stringify(calls),/session_name|Studio/)
    assert.doesNotMatch(result.reply,/label-/)
  }
  const {ask,calls}=fixture({rows:[record(0)]})
  assert.match((await ask('Only attached tmux sessions')).reply,/^0 tmux sessions.*\n.*attached only/)
  assert.equal(calls.length,1)
  const legacy=await ask('Count tmux sessions',coordinator,{readTmux:async()=>'1 tmux session · 1 attached\n• private-label'})
  assert.doesNotMatch(legacy.reply,/private-label/)
})

test('labels cannot create rows, become arguments, or be fetched outside the requested subset',async()=>{
  const {ask,calls}=fixture({name:()=> 'Project\t🌱\n$77\t4\t0\t1712345600\n'+'a'.repeat(40)+'\u202e'})
  const result=await ask('Please show me only attached terminal sessions on this Mac')
  assert.equal(result.engine.name,'tmux')
  assert.equal(result.job,null)
  assert.equal(result.reply.split('\n').length,3)
  assert.match(result.reply,/^1 tmux session · 1 attached\n.*attached only.*\n• Project 🌱 \$77 4 0 1712345600 … · 2 windows · attached$/)
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1].args.slice(0,4),['display-message','-p','-t','$1:'])
  assert.doesNotMatch(JSON.stringify(calls),/Project|Studio|session_path|pane|terminal sessions/)
  const second=fixture()
  assert.match((await second.ask('List tmux sessions detached only')).reply,/label-0/)
  assert.equal(second.calls.length,2)
  assert.equal(second.calls[1].args[3],'$0:')
})

test('missing servers, invalid inventories and disappearing or changed sessions are distinct',async()=>{
  const empty=await fixture({inventory:()=>{throw {stderr:'no server running on hidden'}}}).ask('tmux ls')
  assert.match(empty.reply,/No active tmux sessions/)
  assert.equal(empty.failed,undefined)
  for(const inventory of [()=>({stdout:'raw label'}),()=>({stdout:record(1)+'\n'+record(1)}),
    ()=>({stdout:record(1)+'\n$junk\t1\t0\t1'}),()=>({stdout:record(0),truncated:true}),
    ()=>({stdout:'1'.repeat(65537)}),()=>{throw {stderr:'hidden path and private error'}}]){
    const {ask,calls}=fixture({inventory})
    const result=await ask('List tmux sessions')
    assert.equal(result.failed,true)
    assert.doesNotMatch(result.reply,/raw label|hidden|junk|No active/)
    assert.equal(calls.length,1)
  }
  for(const stale of [()=>{throw Error('private')},()=>({stdout:record(0)+'1\tprivate\n'}),()=>({stdout:''})]){
    const {ask}=fixture({describe:n=>n?{stdout:record(1,3)+'\tcurrent\n'}:stale()})
    const result=await ask('List terminal sessions')
    assert.equal(result.failed,true)
    assert.match(result.reply,/current.*\nSome sessions changed/)
    assert.doesNotMatch(result.reply,/private/)
  }
})

test('each listing stays bounded and preserves inventory order despite concurrent reads',async()=>{
  const rows=Array.from({length:100},(_,i)=>record(i))
  let live=0,peak=0
  const {ask,calls}=fixture({rows,describe:async i=>{
    peak=Math.max(peak,++live)
    await yieldLoop()
    if(!i) await yieldLoop()
    live--
    return {stdout:rows[i]+'\tName '+i+'\n'}
  }})
  const result=await ask('list tmux sessions')
  assert.match(result.reply,/^100 tmux sessions · 50 attached/)
  assert.match(result.reply,/Showing the first 48 sessions/)
  assert.deepEqual(result.reply.match(/Name \d+/g),Array.from({length:48},(_,i)=>'Name '+i))
  assert.equal(calls.length,49)
  assert.ok(peak>1 && peak<=4)
  assert.ok(calls.every(c=>c.bin==='/usr/bin/tmux' && !c.shell && c.timeout>0 && c.timeout<=3000 && c.maxBuffer<=65536))
})

test('owners must select this coordinator, and cancellation or revocation drops the complete response',async()=>{
  const {ask,calls,sender}=fixture()
  for(const device of [{...coordinator,id:'other'},{...coordinator,platform:'windows'}])
    assert.equal((await ask('tmux ls',device)).failed,true)
  assert.equal((await ask('list tmux sessions on Linux')).failed,true)
  assert.equal((await ask('tmux ls',coordinator,{timing:{}})).failed,true)
  sender.account='member'
  assert.equal((await ask('tmux ls')).failed,true)
  assert.equal(calls.length,0)
  for(const mode of ['expired','unpaired','aborted']){
    const pending=Promise.withResolvers()
    const f=fixture({describe:()=>pending.promise})
    const result=f.ask('tmux ls')
    await yieldLoop()
    assert.equal(f.calls.length,3)
    if(mode==='expired') f.sender.expiresAt='2000-01-01T00:00:00Z'
    if(mode==='unpaired') f.hub.clipOwner=()=>undefined
    if(mode==='aborted') f.controller.abort()
    pending.resolve({stdout:record(0)+'\tprivate\n'})
    const final=await result
    assert.equal(final.failed,true)
    assert.doesNotMatch(final.reply,/private/)
  }
})

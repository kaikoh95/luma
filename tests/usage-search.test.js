import test from 'node:test'
import assert from 'node:assert/strict'
import {sessionSearch} from '../web/usage-search.js'

test('Usage searches permitted local titles and model labels without indexing messages or IDs',()=>{
  const id='opaque-id'
  const local={category:'Chat',id,here:true,model:'Apple Intelligence',models:[{model:'Codex CLI'}]}
  const remote={...local,here:false}
  const rows=sessionSearch([remote,local,{...local,category:'Provider check'}, {...local,category:undefined}],
    [{id,title:'Café names',messages:[{text:'unpublished'}],draft:'unpublished'}])
  assert.deepEqual(rows.map(x=>x.title),['','Café names','',''])
  assert.equal(new Set(rows.map(x=>x.key)).size,4)
  assert.deepEqual(rows.filter(x=>x.match(' CaFe  codex ')).map(x=>x.row),[local])
  assert.deepEqual(rows.filter(x=>x.match('provider')).map(x=>x.row.category),['Provider check'])
  for(const x of rows){
    assert.equal(x.match('  '),true)
    assert.equal(x.match('apple CLI'),true)
    assert.equal(x.match('unpublished'),false)
    assert.equal(x.match(id),false)
  }
})

test('an ambiguous, cleared or mismatched thread is never eligible for Open chat',()=>{
  const row={id:'real',category:'Chat',here:true}
  const thread={id:'real',title:'Private'}
  for(const threads of [[],[thread,thread],[{...thread,id:'REAL'}],[{...thread,title:'  '}]]) {
    const [result]=sessionSearch([row],threads)
    assert.equal(result.title,'')
    assert.equal(result.match('private'),false)
  }
  for(const here of [0,null,'true',undefined,1]){
    assert.equal(sessionSearch([{...row,here}],[thread])[0].title,'')
  }
  assert.equal(sessionSearch([row],[thread])[0].title,'Private')
  assert.equal(sessionSearch([row])[0].title,'')
})

test('delegated work links only to a unique, retained parent on this sender',()=>{
  const parent={id:'private-parent',category:'Chat',here:true}
  const titles=[{id:parent.id,title:'Quarterly report'}]
  const work={actor:'delegated',kind:'browser',parentChatId:parent.id,target:'Büro PC',
    provider:'Codex agent',host:'Studio',execution:{effort:'high',permission:'read-only',model:'demo-v3'},prompt:'unpublished'}
  const child={...parent,id:'private-child',work:[work]}
  const [entry]=sessionSearch([child,parent,{...parent,here:false}],titles)
  assert.equal(entry.parent.row,parent)
  assert.equal(entry.match('quarterly delegado'),false)
  assert.equal(entry.match('quarterly BURO studio delegated codex high demo-v3 read-only'),true)
  for(const term of [parent.id,child.id,'unpublished']) assert.equal(entry.match(term),false)
  for(const rows of [[{...child,here:false},parent],[child,parent,parent],[child,{...parent,here:false}],
    [{...child,category:'Goal'},parent],[child]]){
    const [row]=sessionSearch(rows,titles)
    assert.ok(!row.parent)
    assert.equal(row.match('quarterly'),false)
  }
})

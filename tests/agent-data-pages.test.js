import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {agentTools} from '../hub/agent-tools.js'

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-data-pages-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const tools=agentTools(dir),scope={self:'mac',chatId:randomUUID()}
  return {
    write:(name,text)=>tools.run(scope,'files.write',{name,text}),
    read:name=>tools.read(scope,name),
    query:(input,budget)=>tools.run(scope,'data.query',input,{budget,verifyFormat:true})
  }
}

test('filter, sort and limit apply to input rows before all five aggregates, in first-seen group order',async t=>{
  const {write,query}=fixture(t)
  const name='work.csv'
  await write(name,'group,team,n\nA,ops,2\nX,skip,90\nB,ops,10\nA,ops,5\nB,ops,-7\nA,ops,1\n')
  const data={name,where:{column:'team',equals:'ops'},sort:'n',descending:true,limit:4,groupBy:'group'}
  for(const [aggregate,a,b] of [['count',3,1],['sum',8,10],['mean',8/3,10],['min',1,10],['max',5,10]]){
    const options={...data,aggregate,...aggregate==='count'?{}:{column:'n'}}
    const rows=[{group:'B',[aggregate]:b},{group:'A',[aggregate]:a}]
    assert.deepEqual(JSON.parse((await query(options)).text),rows)
    assert.deepEqual(JSON.parse((await query(options,1250)).text),{total:2,offset:0,rows})
  }
  const noRows={name,where:{column:'team',equals:'missing'},aggregate:'count'}
  assert.deepEqual(JSON.parse((await query({...noRows,groupBy:'group'},1250)).text),{total:0,offset:0,rows:[]})
  assert.deepEqual(JSON.parse((await query(noRows,1250)).text),{total:1,offset:0,rows:[{count:0}]})
})

test('JSON groups preserve scalar types, case and literal values with no property lookup',async t=>{
  const {write,query}=fixture(t)
  const name='typed.json',keys=['__proto__',null,'',false,'false',0,'0','A','a']
  await write(name,JSON.stringify([...keys,...keys].map(k=>({k}))))
  const result=await query({name,groupBy:'k',aggregate:'count'},1250)
  assert.deepEqual(JSON.parse(result.text).rows,keys.map(k=>({k,count:2})))
})

test('variable-width projected and grouped pages cover all output exactly once, saves contain every row',async t=>{
  const {write,query,read}=fixture(t)
  const name='long.json'
  const source=Array.from({length:320},(_,i)=>({team:(i%160)+'\\🌱"'.repeat(i%10+1),n:i}))
  await write(name,JSON.stringify(source))
  for(const grouped of [false,true]){
    const options=grouped?{name,groupBy:'team',aggregate:'sum',column:'n'}:{name,select:['team']}
    const expected=grouped?source.slice(0,160).map(({team,n})=>({team,sum:2*n+160})):source.map(({team})=>({team}))
    await assert.rejects(query(options),{status:400})
    for(const budget of [1250,5200]){
      const all=[]
      let offset
      do{
        const result=await query({...options,offset},budget)
        assert.ok(result.text.length<=budget)
        const page=JSON.parse(result.text)
        assert.equal(page.total,expected.length)
        assert.equal(page.offset,all.length)
        assert.ok(page.rows.length>0 && page.rows.length<page.total)
        all.push(...page.rows)
        assert.equal(result.detail,(page.offset+1)+'–'+all.length+' of '+page.total)
        offset=page.nextOffset
        if(offset!==undefined) assert.equal(offset,all.length)
      }while(offset!==undefined)
      assert.deepEqual(all,expected)
    }
    const saveAs=grouped?'groups.json':'rows.json'
    const saved=await query({...options,saveAs},1250)
    assert.equal(saved.artifact.name,saveAs)
    assert.deepEqual(JSON.parse(await read(saveAs)),expected)
    await assert.rejects(query({...options,saveAs},1250),{status:409})
  }
})

test('decoded table values are masked before grouping, paging and saving, with CSV formula escaping intact',async t=>{
  const {write,query,read}=fixture(t)
  const name='input.json'
  await write(name,'[{"pa\\u0073sword":"synthetic-marker","label":"Be\\u0061rer synthetic-marker"},'+
    '{"pa\\u0073sword":"second-marker","label":"=1+2"}]')
  const raw=await query({name},1250)
  assert.doesNotMatch(raw.text,/marker/)
  assert.equal(JSON.parse(raw.text).rows[0].label,'Bearer [redacted]')
  const grouped={name,groupBy:'password',aggregate:'count'}
  assert.deepEqual(JSON.parse((await query(grouped,1250)).text).rows,[{password:'[redacted]',count:2}])
  await query({...grouped,saveAs:'report.json'},1250)
  assert.deepEqual(JSON.parse(await read('report.json')),[{password:'[redacted]',count:2}])
  await query({...grouped,groupBy:'label',saveAs:'report.csv'},1250)
  assert.equal(await read('report.csv'),"label,count\nBearer [redacted],1\n'=1+2,1\n")
})

test('invalid groupings, stale or malformed offsets, oversized rows and partial saves fail cleanly',async t=>{
  const {write,query,read}=fixture(t)
  const name='input.csv'
  await write(name,'team,count,n\nA,1,4\nA,2,synthetic-marker\nB,3,6\n')
  const options={name,aggregate:'count',groupBy:'team'}
  for(const extra of [{groupBy:['team']},{groupBy:'unknown'},{groupBy:null},{groupBy:'count'},
    {aggregate:undefined},{aggregate:'other'},{column:'n'},{select:['team']},{aggregate:'mean',column:'n'},
    {aggregate:'sum',column:'unknown'},{groupBy:'constructor'},{budget:5200},{offset:0,saveAs:'bad.csv'}]){
    await assert.rejects(query({...options,...extra},1250),error=>error.status===400 && !error.message.includes('marker'))
  }
  await assert.rejects(read('bad.csv'),{status:404})
  for(const offset of [-1,0.5,NaN,'0',null,2,3]) await assert.rejects(query({...options,offset},1250),{status:400})
  await assert.rejects(query({...options,offset:0}),{status:400})
  await write('wide.csv','team,n\n'+'x'.repeat(1300)+',1\nsmall,2\n')
  await assert.rejects(query({...options,name:'wide.csv'},1250),{status:422})
  assert.equal(JSON.parse((await query({...options,name:'wide.csv'},5200)).text).total,2)
  await write('huge.csv','team,n\nA,1e308\nA,1e308\n')
  await assert.rejects(query({...options,name:'huge.csv',aggregate:'sum',column:'n'},1250),{status:400})
})

// The process that tests/engine-store.test.js kills. It opens the store it is given, says what it does on stdout and
// waits to be ended. All of it is synthetic.
//   node tests/simulator/store-child.js <file> hold|churn|rows <count>
import {writeSync} from 'node:fs'
import {openStore} from '../../hub/engine-store.js'
import {synthetic} from './real-store.js'

const [file,mode,count]=process.argv.slice(2)
const say=line=>writeSync(1,line+'\n')
// It ends by itself if the test that started it dies.
setTimeout(()=>process.exit(1),60000)
process.stdin.on('end',()=>process.exit(1)).resume()

const entry=(seq,extra={})=>({v:1,seq,at:seq,type:'event',name:'synthetic',value:seq,...extra})
const note=(id,value)=>({table:'notes',id,value:{id,...value}})

const store=openStore({file,...synthetic})
say('opening')
let {entries}=store.open()
say('open')

if(mode==='rows'){
  for(let i=0;i<Number(count);i++){
    await store.append({entries:[entry(i+1)],changes:[note('note-'+i,{revision:1})],flush:false})
  }
  say('written')
}
if(mode==='churn'){
  // Append n holds the entries 2n-1 and 2n and the rows 'a-n' and 'b-n'. It is said only after it was answered.
  for(let n=entries.length/2+1;;n++){
    await store.append({entries:[entry(2*n-1),entry(2*n)],changes:[note('a-'+n,{n}),note('b-'+n,{n})],flush:n%3!==0})
    say('ack '+n)
    if(n%5===0){ store.close(); store.open() }
    await new Promise(setImmediate)
  }
}

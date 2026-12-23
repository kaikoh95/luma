// The baseline's link model, on a clock this file makes itself. No real timer
// and no real time anywhere here.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as contract from './baseline/profiles.js'
import {PACKET,createPacer} from './baseline/link.js'

// The test's clock: a number and a sorted list of timers, moved by the test
function makeClock(){
  let time=0
  const timers=[]
  return {
    now:()=>time,
    timer(at,fn){
      // The pacer releases all that is due when it runs, so it never needs a timer for the present
      assert(at>time,`a timer for ${at} was asked at ${time}`)
      const entry={at,fn}
      let i=timers.length
      while(i && timers[i-1].at>at) i--
      timers.splice(i,0,entry)
      return ()=>{
        const j=timers.indexOf(entry)
        if(j>=0) timers.splice(j,1)
      }
    },
    pending:()=>timers.map(t=>t.at),
    // Moves the time on. Each timer on the way fires at its own time, or `late` ms after it
    to(t,late=0){
      while(timers.length && timers[0].at+late<=t){
        time=Math.max(time,timers[0].at+late)
        timers.shift().fn()
      }
      time=t
    },
    // Moves the time on and serves no timer on the way
    skip(t){
      time=t
    }
  }
}
// A pacer on a clock of its own. Every connection writes what comes out of it
// into one log, with the time it came
function setup(numbers){
  const clock=makeClock(),pacer=createPacer(clock),log=[]
  if(numbers) pacer.set(numbers)
  const open=name=>pacer.open({
    deliver:(direction,piece)=>log.push({at:clock.now(),name,direction,bytes:piece}),
    finish:direction=>log.push({at:clock.now(),name,direction})
  })
  return {clock,pacer,log,open}
}
// The log as [time, connection and direction, bytes or 'end'] rows. Times are
// sums of fractions, so they are compared to a millionth of a millisecond
const round=x=>Math.round(x*1e6)/1e6
const rows=log=>log.map(e=>[round(e.at),e.name+' '+e.direction,e.bytes?e.bytes.length:'end'])
const bytes=(n,seed=0)=>Buffer.from(Array.from({length:n},(_,i)=>(i*7+seed)%251))

test('the profiles and the pace are the shared contract, number for number, and nothing else',()=>{
  assert.deepEqual({...contract},{
    profiles:{
      none:{rttMs:0,downKbps:0,upKbps:0,cpuSlowdown:1,viewport:[1220,870],touch:false},
      constrained:{rttMs:400,downKbps:400,upKbps:400,cpuSlowdown:1,viewport:[1220,870],touch:false},
      'slow-mobile':{rttMs:150,downKbps:1600,upKbps:750,cpuSlowdown:4,viewport:[390,844],touch:true}
    },
    pace:{turnMs:5000,saveMs:1500,keyMs:100}
  })
})

test('a link that was never set hands bytes on at once and uncut',()=>{
  const {clock,log,open}=setup()
  const a=open('a'),sent=bytes(100000)
  a.push('up',sent)
  assert.deepEqual(rows(log),[[0,'a up',100000]])
  assert.deepEqual(log[0].bytes,sent)
  assert.deepEqual(clock.pending(),[])
})

test('bytes take half a round trip each way',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:0,upKbps:0})
  const a=open('a')
  clock.to(1000)
  a.push('up',bytes(100))
  a.push('down',bytes(300))
  clock.to(1199)
  assert.deepEqual(rows(log),[])
  clock.to(1200)
  assert.deepEqual(rows(log),[[1200,'a up',100],[1200,'a down',300]])
  assert.deepEqual(clock.pending(),[])
})

test('a new connection is charged one round trip',()=>{
  const {clock,pacer,log,open}=setup({rttMs:400,downKbps:0,upKbps:0})
  const a=open('a')
  a.push('up',bytes(100))
  clock.to(100)
  a.push('up',bytes(50))
  clock.to(2000)
  // Both arrived before the gate at 400, so both count as arriving there
  assert.deepEqual(rows(log),[[600,'a up',100],[600,'a up',50]])
  // Past the gate only the half round trip is left
  a.push('up',bytes(100))
  clock.to(3000)
  assert.deepEqual(rows(log).slice(2),[[2200,'a up',100]])
  // The gate is the round trip in force at opening, also when the link is fast again before it
  const b=open('b')
  clock.to(3100)
  pacer.set({rttMs:0,downKbps:0,upKbps:0})
  b.push('down',bytes(10))
  clock.to(4000)
  assert.deepEqual(rows(log).slice(3),[[3400,'b down',10]])
  // A connection opened on an unslowed link is never charged, also when the link is slowed later
  const c=open('c')
  pacer.set({rttMs:400,downKbps:0,upKbps:0})
  c.push('up',bytes(100))
  clock.to(5000)
  assert.deepEqual(rows(log).slice(4),[[4200,'c up',100]])
})

test('release times follow size and rate',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),sent=bytes(14600)
  clock.to(1000)
  a.push('down',sent)
  clock.to(3000)
  // Ten packets of 1,460 bytes, each 29.2 ms on the line, then the half round trip
  assert.equal(PACKET,1460)
  assert.deepEqual(rows(log),Array.from({length:10},(_,i)=>[round(1229.2+29.2*i),'a down',1460]))
  assert.equal(rows(log).at(-1)[0],1492)
  assert.deepEqual(Buffer.concat(log.map(e=>e.bytes)),sent)
  // A short last packet is on the line for its own size only: 80 bytes take 1.6 ms
  a.push('down',bytes(3000))
  clock.to(5000)
  assert.deepEqual(rows(log).slice(10),[[3229.2,'a down',1460],[3258.4,'a down',1460],[3260,'a down',80]])
  assert.deepEqual(clock.pending(),[])
})

test('two connections share one rate',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),b=open('b')
  clock.to(1000)
  a.push('down',bytes(7300))
  b.push('down',bytes(7300))
  clock.to(3000)
  // The releases alternate: the first connection's last packet is the ninth, the second's the tenth
  assert.deepEqual(rows(log),Array.from({length:10},(_,i)=>[round(1229.2+29.2*i),(i%2?'b':'a')+' down',1460]))
  assert.deepEqual(rows(log).slice(-2),[[1462.8,'a down',1460],[1492,'b down',1460]])
  // Alone, either would have ended at 1,346
  const alone=setup({rttMs:400,downKbps:400,upKbps:400}),c=alone.open('c')
  alone.clock.to(1000)
  c.push('down',bytes(7300))
  alone.clock.to(3000)
  assert.equal(rows(alone.log).at(-1)[0],1346)
})

test('a change of the numbers between two pushes applies to what arrives after it',()=>{
  const {clock,pacer,log,open}=setup({rttMs:400,downKbps:0,upKbps:0})
  const a=open('a')
  clock.to(1000)
  a.push('down',bytes(10))
  pacer.set({rttMs:100,downKbps:0,upKbps:0})
  a.push('up',bytes(20))
  clock.to(2000)
  // What arrived before the change keeps its half round trip of 200. What arrives after it takes 50
  assert.deepEqual(rows(log),[[1050,'a up',20],[1200,'a down',10]])
})

test('byte order is kept',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const connections={a:open('a'),b:open('b')},sent={}
  clock.to(1000)
  // Awkward sizes at awkward times, on two connections and both ways at once
  let seed=0
  for(const size of [1,1459,1460,1461,5000,2,2921]){
    for(const key of ['a down','b down','a up','b up']){
      const [name,direction]=key.split(' '),piece=bytes(size,seed++)
      connections[name].push(direction,piece)
      sent[key]=[...sent[key]??[],piece]
    }
    clock.to(clock.now()+13.7)
  }
  clock.to(60000)
  for(const [key,pieces] of Object.entries(sent)){
    const got=log.filter(e=>e.name+' '+e.direction===key)
    assert.deepEqual(Buffer.concat(got.map(e=>e.bytes)),Buffer.concat(pieces),key)
    assert(got.every(e=>e.bytes.length<=PACKET),key)
  }
  // Nothing overtakes on one connection and direction, also when the link gets faster between two pushes
  const faster=setup({rttMs:400,downKbps:0,upKbps:0}),c=faster.open('c')
  faster.clock.to(1000)
  c.push('down',bytes(10))
  faster.clock.to(1100)
  faster.pacer.set({rttMs:0,downKbps:0,upKbps:0})
  c.push('down',bytes(20))
  faster.clock.to(2000)
  assert.deepEqual(rows(faster.log),[[1200,'c down',10],[1200,'c down',20]])
})

test('after end, finish comes behind the last bytes of its side',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a')
  clock.to(1000)
  a.push('down',bytes(2920))
  a.end('down')
  clock.to(3000)
  assert.deepEqual(rows(log),[[1229.2,'a down',1460],[1258.4,'a down',1460],[1258.4,'a down','end']])
  // The other side stays open
  a.push('up',bytes(100))
  clock.to(4000)
  assert.deepEqual(rows(log).slice(3),[[3202,'a up',100]])
  assert.deepEqual(clock.pending(),[])
})

test('an end travels like bytes: it waits at the gate and takes half a round trip, and no line time',()=>{
  const {clock,pacer,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  // Nothing waiting, past the gate
  const a=open('a')
  clock.to(1000)
  a.end('up')
  clock.to(2000)
  assert.deepEqual(rows(log),[[1200,'a up','end']])
  // Nothing waiting on a new connection, whose gate is at 2,400
  const b=open('b')
  b.end('down')
  clock.to(3000)
  assert.deepEqual(rows(log).slice(1),[[2600,'b down','end']])
  // Behind bytes that are across the line and not yet released
  const c=open('c')
  clock.to(4000)
  c.push('down',bytes(100))
  clock.to(4100)
  c.end('down')
  clock.to(5000)
  assert.deepEqual(rows(log).slice(2),[[4202,'c down',100],[4300,'c down','end']])
  // Behind bytes that still wait for the line, and no sooner than an end sent alone
  pacer.set({rttMs:0,downKbps:400,upKbps:400})
  c.push('up',bytes(2920))
  pacer.set({rttMs:400,downKbps:400,upKbps:400})
  c.end('up')
  clock.to(6000)
  assert.deepEqual(rows(log).slice(4),[[5029.2,'c up',1460],[5058.4,'c up',1460],[5200,'c up','end']])
  // On a link that is not slowed the end is handed on at once
  const plain=setup(),d=plain.open('d')
  d.end('up')
  assert.deepEqual(rows(plain.log),[[0,'d up','end']])
  assert.deepEqual(clock.pending().concat(plain.clock.pending()),[])
})

test('close drops what is still waiting, and nothing more is released for the connection',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a')
  clock.to(1000)
  // Each way one packet is on the line and one waits behind it
  a.push('down',bytes(2920))
  a.push('up',bytes(2920))
  a.end('up')
  clock.to(1010)
  a.close()
  // Nothing is left to do, so no timer is left either
  assert.deepEqual(clock.pending(),[])
  // What a closed connection is given later is dropped too
  const b=open('b')
  b.close()
  b.push('up',bytes(10))
  b.end('up')
  clock.to(5000)
  assert.deepEqual(rows(log),[])
  assert.deepEqual(clock.pending(),[])
})

test('a close in the middle of a packet train leaves the line to the others once the packet on it has crossed',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),b=open('b')
  clock.to(1000)
  a.push('down',bytes(14600))
  b.push('down',bytes(2920))
  // The closed connection's second packet is on the line from 1,058.4 to 1,087.6 and keeps its place
  clock.to(1070)
  a.close()
  clock.to(5000)
  assert.deepEqual(rows(log),[[1258.4,'b down',1460],[1316.8,'b down',1460]])
  assert.deepEqual(clock.pending(),[])
})

test('counts hold the connections opened and the bytes pushed since the start',()=>{
  const {clock,pacer,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  assert.deepEqual(pacer.counts(),{opened:0,bytesUp:0,bytesDown:0})
  const a=open('a'),b=open('b')
  a.push('up',bytes(100))
  a.push('down',bytes(2000))
  b.push('down',bytes(50))
  // Bytes count when they are pushed: none of these has been released yet
  assert.deepEqual(pacer.counts(),{opened:2,bytesUp:100,bytesDown:2050})
  // A close takes nothing back, and a closed connection adds nothing
  b.close()
  b.push('up',bytes(7))
  clock.to(5000)
  assert.deepEqual(pacer.counts(),{opened:2,bytesUp:100,bytesDown:2050})
})

test('waiting holds the bytes pushed and not yet released, each way',()=>{
  const {clock,pacer,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a')
  clock.to(1000)
  assert.deepEqual([a.waiting('down'),a.waiting('up')],[0,0])
  a.push('down',bytes(2920))
  a.push('up',bytes(100))
  assert.deepEqual([a.waiting('down'),a.waiting('up')],[2920,100])
  // Bytes that have crossed the line still wait until they are released
  clock.to(1202)
  assert.deepEqual([a.waiting('down'),a.waiting('up')],[2920,0])
  clock.to(1229.2)
  assert.equal(a.waiting('down'),1460)
  clock.to(1258.4)
  assert.equal(a.waiting('down'),0)
  // A close drops them
  a.push('down',bytes(500))
  a.close()
  assert.equal(a.waiting('down'),0)
  // Bytes no longer count by the time they are handed over
  const seen=[]
  const b=pacer.open({deliver:direction=>seen.push(b.waiting(direction)),finish(){}})
  clock.to(2000)
  b.push('up',bytes(2920))
  clock.to(3000)
  assert.deepEqual(seen,[1460,0])
})

test('a timer that fires late never adds up',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a')
  clock.to(1000)
  a.push('down',bytes(14600))
  // Every timer fires 5 ms late. Each packet then comes 5 ms late, the tenth as much as the first
  clock.to(3000,5)
  assert.deepEqual(rows(log),Array.from({length:10},(_,i)=>[round(1234.2+29.2*i),'a down',1460]))
})

test('a run that comes late releases everything that is due, in order',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),sent=bytes(14600)
  clock.to(1000)
  a.push('down',sent)
  // One second passes with no timer served. The one timer that was asked for then fires once
  clock.skip(2000)
  assert.equal(clock.pending().length,1)
  clock.to(2000)
  assert.deepEqual(rows(log),Array.from({length:10},()=>[2000,'a down',1460]))
  assert.deepEqual(Buffer.concat(log.map(e=>e.bytes)),sent)
  assert.deepEqual(clock.pending(),[])
})

test('set and close meet the line as it stands, also when a timer is late',()=>{
  const numbers={rttMs:400,downKbps:400,upKbps:400}
  const one=setup(numbers),a=one.open('a')
  one.clock.to(1000)
  a.push('down',bytes(14600))
  // The second packet went on the line at 1,029.2, at the old rate, though no timer has fired since
  one.clock.skip(1040)
  one.pacer.set({...numbers,downKbps:800})
  one.clock.to(3000)
  assert.deepEqual(rows(one.log),[[1229.2,'a down',1460],[1258.4,'a down',1460],
    ...Array.from({length:8},(_,i)=>[round(1273+14.6*i),'a down',1460])])
  // The closed connection's second packet went on the line at 1,058.4 and keeps its place until 1,087.6
  const two=setup(numbers),b=two.open('b'),c=two.open('c')
  two.clock.to(1000)
  b.push('down',bytes(14600))
  c.push('down',bytes(2920))
  two.clock.skip(1070)
  b.close()
  two.clock.to(3000)
  assert.deepEqual(rows(two.log),[[1258.4,'c down',1460],[1316.8,'c down',1460]])
  // Bytes that were due before a late close go with the rest: a closed connection hears nothing more
  const three=setup({...numbers,downKbps:0}),d=three.open('d')
  three.clock.to(1000)
  d.push('down',bytes(100))
  three.clock.skip(1300)
  d.close()
  three.clock.to(3000)
  assert.deepEqual(rows(three.log),[])
})

test('a packet that is ready while the line is busy starts when the line is free and its turn has come',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),b=open('b')
  clock.to(1000)
  a.push('down',bytes(2920))
  // The first packet is on the line until 1,029.2
  clock.to(1010)
  b.push('down',bytes(1460))
  clock.to(3000)
  // The newcomer does not wait for the rest of the other push: that connection has had its turn
  assert.deepEqual(rows(log),[[1229.2,'a down',1460],[1258.4,'b down',1460],[1287.6,'a down',1460]])
})

test('a connection before its gate neither holds the line nor loses its turn',()=>{
  const numbers={rttMs:400,downKbps:400,upKbps:400}
  const {clock,log,open}=setup(numbers)
  const a=open('a')
  clock.to(700)
  const b=open('b')
  clock.to(1000)
  b.push('down',bytes(1460))
  a.push('down',bytes(14600))
  clock.to(3000)
  // b's packet came first but is ready only at its gate, 1,100. a's fourth is then on the line, and b takes
  // the next turn at 1,116.8
  assert.deepEqual(rows(log),[
    ...[1229.2,1258.4,1287.6,1316.8].map(at=>[at,'a down',1460]),
    [1346,'b down',1460],
    ...Array.from({length:6},(_,i)=>[round(1375.2+29.2*i),'a down',1460])
  ])
  // On an idle line a packet starts at its gate
  const idle=setup(numbers)
  idle.clock.to(700)
  const c=idle.open('c')
  idle.clock.to(1000)
  c.push('down',bytes(1460))
  idle.clock.to(3000)
  assert.deepEqual(rows(idle.log),[[1329.2,'c down',1460]])
})

test('a connection that pushes again while its packet is on the line waits its turn like any other',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),b=open('b')
  clock.to(1000)
  a.push('down',bytes(1460))
  clock.to(1005)
  b.push('down',bytes(2920))
  clock.to(1010)
  a.push('down',bytes(1460))
  clock.to(3000)
  assert.deepEqual(rows(log),[[1229.2,'a down',1460],[1258.4,'b down',1460],[1287.6,'a down',1460],[1316.8,'b down',1460]])
})

test('set while packets wait: the packet on the line keeps its time, the ones behind it take the new rate',()=>{
  const {clock,pacer,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a')
  clock.to(1000)
  a.push('down',bytes(14600))
  // The second packet is on the line from 1,029.2 to 1,058.4
  clock.to(1040)
  pacer.set({rttMs:100,downKbps:800,upKbps:800})
  clock.to(3000)
  // Eight packets at 14.6 ms each. All ten keep the half round trip of 200 they arrived with
  assert.deepEqual(rows(log),[[1229.2,'a down',1460],[1258.4,'a down',1460],
    ...Array.from({length:8},(_,i)=>[round(1273+14.6*i),'a down',1460])])
})

test('a cap that goes while packets wait: the packet on the line crosses, then all that waits leaves uncut',()=>{
  const {clock,pacer,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),b=open('b'),sent=bytes(14600)
  clock.to(1000)
  a.push('down',sent)
  b.push('down',bytes(1460))
  // a's first packet is on the line until 1,029.2. Behind it wait b's packet and the rest of a's push
  clock.to(1010)
  pacer.set({rttMs:400,downKbps:0,upKbps:0})
  clock.to(3000)
  assert.deepEqual(rows(log),[[1229.2,'a down',1460],[1229.2,'b down',1460],[1229.2,'a down',13140]])
  assert.deepEqual(Buffer.concat(log.filter(e=>e.name==='a').map(e=>e.bytes)),sent)
  // And a cap that comes while a push waits at its gate cuts that push
  const c=open('c')
  c.push('up',bytes(2920))
  pacer.set({rttMs:400,downKbps:400,upKbps:400})
  clock.to(5000)
  assert.deepEqual(rows(log).slice(3),[[3629.2,'c up',1460],[3658.4,'c up',1460]])
})

test('a push of one byte is a packet of one byte',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a')
  clock.to(1000)
  for(let i=0;i<5;i++) a.push('up',bytes(1,i))
  clock.to(3000)
  // 8 bits at 400 kbit/s take 0.02 ms. A packet never holds bytes of two pushes
  assert.deepEqual(rows(log),[1200.02,1200.04,1200.06,1200.08,1200.1].map(at=>[at,'a up',1]))
  assert.deepEqual(Buffer.concat(log.map(e=>e.bytes)),Buffer.from([0,1,2,3,4]))
})

test('a push much larger than a packet crosses packet by packet',()=>{
  const {clock,log,open}=setup({rttMs:400,downKbps:400,upKbps:400})
  const a=open('a'),sent=bytes(1000000)
  clock.to(1000)
  a.push('down',sent)
  clock.to(1229.2)
  assert.equal(log.length,1)
  assert.equal(a.waiting('down'),1000000-1460)
  clock.to(60000)
  // 684 full packets and one of 1,360 bytes: 20 s on the line in all
  assert.equal(log.length,685)
  assert.deepEqual([rows(log).at(0),rows(log).at(-1)],[[1229.2,'a down',1460],[21200,'a down',1360]])
  assert.deepEqual(Buffer.concat(log.map(e=>e.bytes)),sent)
  assert.deepEqual(clock.pending(),[])
})

test('each direction has a line of its own',()=>{
  const {clock,log,open}=setup({rttMs:150,downKbps:1600,upKbps:750})
  const a=open('a')
  clock.to(1000)
  a.push('up',bytes(2920))
  a.push('down',bytes(2920))
  clock.to(3000)
  // Down a packet takes 7.3 ms. Up it is 11,680 bits at 750 kbit/s, about 15.6 ms. Neither waits for the other
  assert.deepEqual(rows(log),[
    [1082.3,'a down',1460],[1089.6,'a down',1460],
    [round(1075+11680/750),'a up',1460],[round(1075+2*11680/750),'a up',1460]
  ])
})

test('set refuses a number that is missing, negative or not finite, and keeps the numbers it had',()=>{
  const {clock,pacer,log,open}=setup({rttMs:400,downKbps:0,upKbps:0})
  const a=open('a')
  for(const wrong of [{rttMs:100},{rttMs:100,downKbps:-1,upKbps:0},{rttMs:NaN,downKbps:0,upKbps:0},
      {rttMs:100,downKbps:0,upKbps:Infinity},{rttMs:'100',downKbps:0,upKbps:0}])
    assert.throws(()=>pacer.set(wrong),/rttMs, downKbps and upKbps/,JSON.stringify(wrong))
  clock.to(1000)
  a.push('up',bytes(10))
  clock.to(2000)
  assert.deepEqual(rows(log),[[1200,'a up',10]])
})

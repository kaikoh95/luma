export const PACKET=1460

export function createPacer({now,timer}){
  let rtt=0,due=[],cancel
  const lines={up:{kbps:0,free:0,sides:[]},down:{kbps:0,free:0,sides:[]}}
  const total={opened:0,up:0,down:0}
  const start=line=>Math.max(line.free,Math.min(...line.sides.map(side=>side.parts[0].ready)))
  // Releases wait in the order of their times. On one connection and direction
  // nothing overtakes: a release is never earlier than the one before it.
  // A release without bytes is the end of that side
  function release(side,at,bytes){
    side.last=Math.max(side.last,at)
    let i=due.length
    while(i && due[i-1].at>side.last) i--
    due.splice(i,0,{at:side.last,side,bytes})
  }
  function advance(t){
    for(const line of [lines.up,lines.down]){
      for(let at;(at=start(line))<=t;){
        const side=line.sides.filter(side=>side.parts[0].ready<=at).reduce((a,b)=>b.crossed<a.crossed?b:a)
        const part=side.parts[0]
        const n=line.kbps?Math.min(PACKET,part.bytes.length):part.bytes.length
        line.free=side.crossed=at+(line.kbps?n*8/line.kbps:0)
        release(side,line.free+part.half,part.bytes.subarray(0,n))
        if(n<part.bytes.length) part.bytes=part.bytes.subarray(n)
        else{
          side.parts.shift()
          if(!side.parts.length){
            line.sides.splice(line.sides.indexOf(side),1)
            if(side.end!==undefined) release(side,side.end)
          }
        }
      }
    }
  }
  function run(){
    const t=now()
    advance(t)
    while(due.length && due[0].at<=t){
      const {side,bytes}=due.shift()
      if(bytes){
        side.waiting-=bytes.length
        side.deliver(side.direction,bytes)
      }else side.finish(side.direction)
    }
    cancel?.()
    const next=Math.min(start(lines.up),start(lines.down),due[0]?.at??Infinity)
    cancel=next<Infinity?timer(next,run):null
  }
  return {
    set({rttMs,downKbps,upKbps}){
      if(![rttMs,downKbps,upKbps].every(n=>Number.isFinite(n) && n>=0))
        throw new Error('rttMs, downKbps and upKbps must each be a number of 0 or more')
      advance(now())
      rtt=rttMs
      lines.down.kbps=downKbps
      lines.up.kbps=upKbps
    },
    open({deliver,finish}){
      total.opened++
      const gate=now()+rtt
      const side=direction=>({direction,parts:[],waiting:0,crossed:0,last:0,deliver,finish})
      const sides={up:side('up'),down:side('down')}
      let closed=false
      return {
        push(direction,bytes){
          if(closed) return
          const side=sides[direction]
          total[direction]+=bytes.length
          side.waiting+=bytes.length
          if(!side.parts.length) lines[direction].sides.push(side)
          side.parts.push({bytes,ready:Math.max(now(),gate),half:rtt/2})
          run()
        },
        end(direction){
          if(closed) return
          const side=sides[direction]
          side.end=Math.max(now(),gate)+rtt/2
          if(!side.parts.length) release(side,side.end)
          run()
        },
        close(){
          advance(now())
          closed=true
          const others=side=>side!==sides[side.direction]
          lines.up.sides=lines.up.sides.filter(others)
          lines.down.sides=lines.down.sides.filter(others)
          due=due.filter(({side})=>others(side))
          run()
        },
        waiting:direction=>closed?0:sides[direction].waiting
      }
    },
    counts:()=>({opened:total.opened,bytesUp:total.up,bytesDown:total.down})
  }
}

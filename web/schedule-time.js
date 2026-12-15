// Schedule editors use the same calendar rules as hub/schedules.js. No
// network requests, slot reservation or clock polling during an edit.
const day=86400000
let recent
export function calendar(timeZone){
  if(recent && recent.zone===timeZone) return recent.wall
  if(typeof timeZone!=='string' || !/^[a-z0-9_+/-]{1,80}$/i.test(timeZone)) throw Error('Choose a valid time zone.')
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone,hourCycle:'h23',year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit'})
  const wall=instant=>{
    const parts=formatter.formatToParts(new Date(instant))
    const p=Object.fromEntries(parts.map(({type,value})=>[type,value]))
    return p.year.padStart(4,'0')+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute
  }
  recent={zone:timeZone,wall}
  return wall
}
export const wallTime=(iso,zone)=>calendar(zone)(iso)

// A chosen wall time must round-trip. A later recurrence that falls into a
// gap instead moves forward by the offset change, as Temporal does.
function resolve(wall,local,compatible){
  const naive=Date.parse(wall+'Z')
  if(!Number.isFinite(naive) || new Date(naive).toISOString().slice(0,16)!==wall) return []
  const offsets=new Set()
  for(const delta of [-day,0,day]){
    const sample=naive+delta
    offsets.add(Date.parse(local(sample)+'Z')-sample)
  }
  const times=[...offsets].map(offset=>naive-offset).sort((a,b)=>a-b)
  const exact=times.filter(ms=>local(ms)===wall)
  if(exact.length || !compatible) return exact
  return times.filter(ms=>local(ms)>wall)
}

export function occurrences(wall,local){
  return resolve(wall,local,false)
}

function instant(value){
  if(typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?Z$/.test(value)){
    const ms=Date.parse(value)
    if(Number.isFinite(ms) && new Date(ms).toISOString().slice(0,16)===value.slice(0,16)) return ms
  }
  throw Error('Choose a valid start time.')
}

export function schedulePreview({firstAt,cadence,timeZone,minutes},existing){
  const first=instant(firstAt),local=calendar(timeZone)
  const slots=[],add=ms=>slots.push(new Date(ms).toISOString())
  if(cadence==='once') add(first)
  else if(cadence==='interval'){
    if(!Number.isInteger(minutes) || minutes<5 || minutes>10080)
      throw Error('Enter an interval of 5 to 10,080 whole minutes.')
    for(let i=0;i<3;i++) add(first+i*minutes*60000)
  }else{
    if(!['daily','weekly','weekdays'].includes(cadence)) throw Error('Choose a repeat frequency.')
    const unchanged=existing?.nextAt===new Date(first).toISOString() && existing.timeZone===timeZone &&
      existing.cadence===cadence && (existing.minutes??0)===0
    const anchor=unchanged?instant(existing.firstAt):first
    const base=local(anchor)
    const weekday=new Date(base+'Z').getUTCDay()
    const start=Date.parse(local(first).slice(0,10)+'T00:00Z')
    // Keep an explicit fold choice for the first eligible day. All other
    // calendar slots start from the original wall clock, even after a gap.
    let previous=first-1
    for(let i=0;i<=21 && slots.length<3;i++){
      const date=new Date(start+i*day),dow=date.getUTCDay()
      if(cadence==='weekdays' && (dow===0 || dow===6)) continue
      if(i && cadence==='weekly' && dow!==weekday) continue
      const wall=date.toISOString().slice(0,10)+base.slice(10)
      const ms=i?resolve(wall,local,true)[0]+anchor%60000:first
      if(ms>previous){add(ms);previous=ms}
    }
    if(slots.length!==3) throw Error('Choose another date or time zone.')
  }
  return slots
}

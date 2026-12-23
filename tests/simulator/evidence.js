// What the checks leave for exit, and what plays a fault schedule.
const collected=[]

// Each check hands in its logs here, so that the check over all of them can tell one that left nothing.
export function collect({check,logs=[],activity=[],results=[],requests=[]}){
  collected.push(structuredClone({check,logs,activity,results,requests}))
}
export const all=()=>structuredClone(collected)

// Plays the rows of a fault schedule (Contract P). nth counts from 1 for each hop and message. forEngine has
// already left out the rows that are not for the requester, so `for` is not read. One player that several ports
// share answers used() for all of them: the rows that never fired, on which a test fails.
export function player(rows=[]){
  const counts=new Map(), fired=new Set()
  return {
    play(hop,message){
      const key=hop+' '+message
      const nth=(counts.get(key)??0)+1
      counts.set(key,nth)
      // a row of hub-store counts only some appends, and createWorld turns it into store.fault
      const row=rows.find(one=>one.hop===hop && one.message===message && one.nth===nth && one.hop!=='hub-store')
      if(row) fired.add(row)
      return row??null
    },
    used:()=>rows.filter(row=>row.hop!=='hub-store' && !fired.has(row))
  }
}
// A port takes the rows themselves or a player that it shares with others.
export const playerOf=schedule=>Array.isArray(schedule) || !schedule?player(schedule??[]):schedule

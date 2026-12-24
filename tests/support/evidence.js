// Plays named faults at named messages, for machines.js and models.js.
//
//   player(rows = [])  rows: [{hop, message, nth, what, ms}]. nth counts from 1 for each hop and message.
//     .play(hop, message)  call once per message: the row that this one meets, or null
//     .add(row)            one more row; its nth (default 1) counts from now
//     .used()              the rows that never fired
//   playerOf(rowsOrPlayer)  a port takes either

export function player(rows = []) {
  const list = [...rows],
    counts = new Map(),
    fired = new Set()
  const seen = (hop, message) => counts.get(hop + ' ' + message) ?? 0
  return {
    play(hop, message) {
      const nth = seen(hop, message) + 1
      counts.set(hop + ' ' + message, nth)
      const row = list.find(one => one.hop === hop && one.message === message && one.nth === nth)
      if (row) fired.add(row)
      return row ?? null
    },
    add({nth = 1, ...row}) {
      list.push({...row, nth: seen(row.hop, row.message) + nth})
    },
    used: () => list.filter(row => !fired.has(row))
  }
}

export const playerOf = schedule => (Array.isArray(schedule) || !schedule ? player(schedule ?? []) : schedule)

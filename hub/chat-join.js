// @ts-check
// Joining the copies of a chat, and a run in the form of today (Contract 5.13, part 9). Pure.
import {sha} from './engine-identity.js'

// A UUID made from any ID. Its place 15 is 5: the 8 there is the reply of a portal box.
const uuidOf = id => {
  const hex = sha(id).slice(7)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

// The turn ID that today's clients know a run by: that of its chatturn row, else one made from the ID of its turn.
export function todayTurn(view, run) {
  const kept = view.text('chatturn_' + run.operation.slice(3))?.text
  return kept ? JSON.parse(kept).turn : uuidOf(run.turn ?? run.id)
}

// The reply of a portal box carries the ID of its question with the digit 8 at place 15.
const replyId = id => id.slice(0, 14) + '8' + id.slice(15)

// Two sequences of turns as one. The order inside each stays. A turn of one alone goes before the next turn they
// share, whatever its clock says, and only between turns of one side alone does at decide.
function lay(held, come, comeLeads) {
  const inHeld = new Set(held.map(turn => turn.turn)),
    inCome = new Map(come.map(turn => [turn.turn, turn]))
  const out = [],
    done = new Set()
  const emit = turn => {
    if (done.has(turn.turn)) return
    done.add(turn.turn)
    out.push(inHeld.has(turn.turn) ? (held.find(found => found.turn === turn.turn) ?? turn) : turn)
  }
  let i = 0,
    j = 0
  while (i < held.length || j < come.length) {
    const x = held[i],
      y = come[j]
    if (x && done.has(x.turn)) i++
    else if (y && done.has(y.turn)) j++
    else if (!x) emit(y)
    else if (!y || x.turn === y.turn) emit(x)
    else {
      const xShared = inCome.has(x.turn),
        yShared = inHeld.has(y.turn)
      if (xShared && !yShared) emit(y)
      else if (yShared && !xShared) emit(x)
      else if (xShared) emit(comeLeads ? y : x)
      else emit(x.at < y.at || (x.at === y.at && x.turn < y.turn) ? x : y)
    }
  }
  return out
}

export function join(row, mark, batch, known) {
  const report = {added: 0, joined: 0, longer: 0, kept: [], refused: []}
  if (mark.deleted) {
    report.refused = batch.turns.map(turn => ({turn: turn.turn, code: 'deleted'}))
    return {row, mark, changed: false, report}
  }
  const ran = new Set(known.flatMap(id => [id, replyId(id)]))
  report.kept = batch.turns.filter(turn => ran.has(turn.turn)).map(turn => turn.turn)
  const come = batch.turns.filter(turn => !ran.has(turn.turn))
  const held = row.body.turns
  const turns = lay(held, come, batch.source === 'coordinator')
  const changed = turns.length !== held.length || turns.some((turn, i) => turn !== held[i])
  return {row: changed ? {...row, revision: row.revision + 1, body: {...row.body, turns}} : row, mark, changed, report}
}

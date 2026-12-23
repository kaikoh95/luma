// The index of runs by chat in the journal (Contract J). Plain data copied from Contracts N, S and J.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import { createStore } from './simulator/store.js'

const all = ['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves = {
  running:all.filter(s=>s!=='running'), waiting:['running','denied','stopped','blocked','unavailable','failed'],
  reported:['done','unknown'], blocked:['running','denied','stopped','failed'], unavailable:['running','stopped'],
  unknown:['done','reported','failed','stopped','blocked'], done:[], denied:[], stopped:[], failed:[]
}
const versions = [1,0]
const owner = { kind:'coordinator', id:'m-0', account:'acct-1', machine:'m-0', grant:'none', origin:'none' }
const head = (run, entry) => ({ epoch:1, workspace:'ws-1', account:'acct-1', requester:owner, run, step:null, operation:null,
  ...entry })

// The same made-up history each time.
const dice = seed => () => (seed = (seed*48271) % 2147483647) / 2147483647

// What a reader finds by going over every stored entry.
function walk (store) {
  const reader = store.copy(), { entries } = reader.open()
  reader.close()
  const runs = new Map()
  for (const entry of entries) {
    if (entry.type === 'run.opened') {
      runs.set(entry.run, { id:entry.run, chat:entry.chat, state:'running', at:entry.at, seq:entry.seq, moved:entry.seq })
    } else if (entry.type === 'steered') runs.get(entry.run).moved = entry.seq
    else if (entry.type === 'state' && entry.of === 'run') runs.get(entry.run).state = entry.to
  }
  const chats = new Map()
  for (const run of runs.values()) {
    if (!chats.has(run.chat)) chats.set(run.chat, [])
    chats.get(run.chat).push(run)
  }
  const one = new Map(), listed = []
  for (const [id, own] of chats) {
    const newest = own.reduce((a, b) => b.seq > a.seq ? b : a)
    one.set(id, { rows:[], runs:own.map(run => run.id), revision:Math.max(...own.map(run => run.moved)) })
    listed.push({ id, runs:own.length, at:newest.at, seq:newest.seq,
      state:own.some(run => run.state === 'waiting') ? 'waiting'
        : own.some(run => run.state === 'running') ? 'running' : 'idle' })
  }
  listed.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { one, listed }
}

function agrees (journal, store) {
  const { one, listed } = walk(store)
  assert.deepEqual(journal.view.chats(), listed)
  for (const [id, chat] of one) assert.deepEqual(journal.view.chat(id), chat, id)
  assert.equal(journal.view.chat('chat_none'), null)
}

test('the index equals the walk after 5,000 made-up entries, after a restart and after a crash', { timeout:60000 }, async () => {
  let now = 0, tick = 0
  // Several appends share a time, so that the order of two chats falls to their IDs.
  const clock = { now:() => now + Math.floor(tick++ / 4), sleep:async () => {} }
  const store = createStore({ clock })
  const open = () => openJournal({ store, clock, moves, versions })
  const roll = dice(7)
  const pick = list => list[Math.floor(roll()*list.length)]
  const states = new Map()   // run -> its state, as the maker of the entries knows it
  let written = 0, made = 0

  const entry = () => {
    const chance = roll()
    if (!states.size || chance < 0.3) {
      const run = 'run_' + (++made)
      states.set(run, 'running')
      return head(run, { type:'run.opened', chat:'chat_' + Math.floor(roll()*60), turn:null,
        kind:'command', parent:null, contract:1, registry:1, asked:[0], deadline:null, automation:null, draftedBy:null })
    }
    const run = pick([...states.keys()].slice(-80))
    if (chance < 0.45) return head(run, { type:'steered', text:'text_s', applied:'now' })
    const from = states.get(run), to = moves[from].length ? pick(moves[from]) : null
    if (to === null) return head(run, { type:'event', name:'progress', value:1 })
    states.set(run, to)
    return head(run, { type:'state', of:'run', from, to, reason:null })
  }
  const write = async (journal, count) => {
    while (count > 0) {
      const entries = Array.from({ length:Math.min(count, 1 + Math.floor(roll()*12)) }, entry)
      count -= entries.length
      written += entries.length
      await journal.transact(() => ({ entries, changes:[] }), { flush:true })
    }
  }

  let journal = open()
  // Chats that nothing runs in any more. The dice never touch them.
  const quiet = [1, 2, 3].flatMap(n => [
    head('run_quiet_' + n, { type:'run.opened', chat:'chat_quiet_' + n, turn:null, kind:'command', parent:null, contract:1,
      registry:1, asked:[0], deadline:null, automation:null, draftedBy:null }),
    head('run_quiet_' + n, { type:'state', of:'run', from:'running', to:'done', reason:null })])
  await journal.transact(() => ({ entries:quiet, changes:[] }), { flush:true })
  written += quiet.length
  await write(journal, 3000 - quiet.length)
  agrees(journal, store)
  await journal.close()

  journal = open()                    // after a restart
  agrees(journal, store)
  await write(journal, 1000)
  agrees(journal, store)

  store.crash()                       // after a crash: nothing closed the journal
  journal = open()
  agrees(journal, store)
  await write(journal, 1000)
  agrees(journal, store)
  assert.equal(written, 5000)
  assert.ok(journal.view.chats().length > 50)
  assert.deepEqual([...new Set(journal.view.chats().map(chat => chat.state))].sort(), ['idle','running','waiting'])
  await journal.close()
})

test('activitySeq(kind) equals the seq of the last entry of that kind in activity(), 0 for none, also after a restart', async () => {
  let now = 0
  const clock = { now:() => ++now, sleep:async () => {} }
  const store = createStore({ clock })
  const open = () => openJournal({ store, clock, moves, versions })
  const row = { connection:'none', action:'luma.status', target:'none', state:'denied', receipt:'none', route:'direct', count:1,
    address:null }
  const kinds = ['effect','read','refused','usage']
  const equals = journal => {
    for (const kind of kinds)
      assert.equal(journal.view.activitySeq(kind), journal.view.activity().findLast(entry => entry.kind === kind)?.seq ?? 0, kind)
  }
  let journal = open()
  equals(journal)
  await journal.transact(() => ({ entries:['read','effect','read','refused','effect']
    .map(kind => head(null, { type:'activity', kind, row })), changes:[] }), { flush:true })
  assert.deepEqual(kinds.map(kind => journal.view.activitySeq(kind)), [5, 3, 4, 0])
  equals(journal)
  await journal.close()
  journal = open()
  assert.deepEqual(kinds.map(kind => journal.view.activitySeq(kind)), [5, 3, 4, 0])
  equals(journal)
  await journal.close()
})

// Contract 4G over the real code: fixed cases for every break that a reader found on a model, and random rounds
// with fixed seeds. A failing random seed is printed, and `round(seed, {trace:[]})` of the helper tells its steps.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createWorld, differences, lostLines, reachable, rounds, T0} from './simulator/rounds.js'

const started=performance.now()

// ---------------------------------------------------------------- the words of the fixed cases
const SIX=T0+'six from A\n'
const ONE='ONE from B\ntwo\nthree\nfour\nfive\n', MINE='ONE from A\ntwo\nthree\nfour\nfive\n'

const note=(w, id='A')=>w.view.row('notes', id)
const open=(w, id='A')=>w.view.rows('held').filter(row=>row.item===id && !row.closed)
const openOnDevice=device=>device.held().find(row=>!row.early)
// The line stands in a note, in an open held row or in a body that op restore brings back.
const kept=(w, ...lines)=>{
  for(const line of lines) assert.ok(reachable(w).includes(line), 'lost: '+line)
}
// The backup is made now, and the answer restores it.
const cut=w=>w.backup()
async function end(w, devices=w.devices){
  for(let lap=0;lap<3;lap++) for(const device of devices) await device.sync()
}
// A case ends with nothing waiting, equal copies and every request answered the same twice.
async function run(body, {devices=2}={}){
  const w=await createWorld({devices})
  const [a,b]=w.devices
  const settled=await body(w, a, b) ?? w.devices
  assert.deepEqual(w.violations, [])
  assert.deepEqual(differences(w, settled), [])
  await w.journal.close()
}

// B wrote line one first, so what A wrote there is held.
async function conflict(a, b){
  await b.type(ONE); await b.sync()
  await a.type(MINE); await a.sync()
}

// ---------------------------------------------------------------- breaks 1 to 19 of the second reader
const breaks={
  async B1(w, a){
    await a.type(SIX)
    const restore=cut(w)
    await a.sync()
    await restore()
    await a.type('ONE\ntwo\nthree\nfour\nfive\nsix from A\n')
    await a.feed()
    await a.type('ONE\nTWO\nthree\nfour\nfive\nsix from A\n')
    await end(w)
    kept(w, 'six from A', 'TWO')
  },
  // The owner was shown the device's own text beside the question: the choice asks again and drops nothing.
  async B2(w, a, b){
    await conflict(a, b)
    const shown={status:'known', title:'Plan', text:MINE, diagrams:[], published:null, files:[]}
    await a.edit('A', {op:'resolve', held:openOnDevice(a).id, choice:'restore'}, shown)
    await end(w)
    assert.equal(note(w).body.text, ONE)
    assert.ok(open(w).some(row=>row.change.fields.text===MINE))
  },
  async B3a(w, a, b){
    await b.title('Plan B'); await b.sync()
    await a.remove(); await a.sync()
    await b.type(ONE); await b.sync()
    await a.type(MINE); await end(w)
    assert.ok(open(w).some(row=>row.change.op!=='delete' && row.change.fields.text===MINE))
  },
  async B3b(w, a, b){
    await conflict(a, b)
    await b.title('Plan B'); await b.sync()
    await a.remove(); await end(w)
    assert.ok(open(w).some(row=>row.change.op!=='delete' && row.change.fields.text===MINE))
  },
  async B4(w, a, b){
    await b.type(ONE); await b.title('Plan B'); await b.sync()
    await a.type(MINE); await a.title('Plan A'); await a.send()
    const early=a.held().find(row=>row.early)
    await assert.rejects(a.resolve(early, 'discard'))
    await a.feed()
    kept(w, 'ONE from A', 'Plan A')
    assert.ok(a.held().some(row=>row.row.change.fields.text===MINE && row.row.change.fields.title==='Plan A'))
    await end(w)
  },
  async B5(w, a, b){
    await conflict(a, b)
    await a.resolve(openOnDevice(a), 'new')
    await a.feed()
    await end(w)
    assert.equal(note(w).body.text, ONE)
    assert.equal(a.row('A').row.body.text, ONE)
  },
  async B6(w, a){
    const restore=cut(w)
    await a.edit('N', {op:'create', fields:{text:'new note\n', title:'N'}}); await a.sync()
    await restore()
    await a.sync(); await a.sync()
    await a.resolve(openOnDevice(a), 'discard')
    await end(w)
    assert.equal(note(w, 'N'), null)
    assert.equal(a.row('N'), undefined)
  },
  async B7(w, a, b){
    await b.type(ONE); await b.sync()
    const restore=cut(w)
    await a.type(MINE); await a.sync()
    await a.type('ONE from A, more\ntwo\nthree\nfour\nfive\n', {text:MINE})
    await restore()
    await end(w)
    assert.equal(open(w).length, 1)
    kept(w, 'ONE from A, more')
  },
  // Break 9 by plain use: nothing of this queue is refused for good, so no entry waits for ever.
  async B8(w, a, b){
    await b.title('Plan B'); await b.sync()
    await a.remove(); await a.sync()
    await b.title('Plan C'); await b.sync()
    await a.title('Plan A'); await a.send()
    await a.feed()
    const question=a.held().find(row=>!row.early && row.row.change.op==='edit')
    await a.resolve(question, 'new')
    await a.sync()
    await a.title('Plan D'); await end(w)
    assert.deepEqual(a.outbox(), [])
    kept(w, 'Plan D')
  },
  async B9(w){
    // A new device makes a note and types on in it, both before its first feed.
    const [, , d]=w.devices
    await d.edit('N', {op:'create', fields:{text:'new note\n', title:'N'}})
    await d.type('new note\nmore\n', undefined, 'N')
    await end(w)
    assert.deepEqual(open(w, 'N'), [])
    assert.equal(note(w, 'N').body.text, 'new note\nmore\n')
  },
  async B10(w, a, b){
    await b.type('one\ntwo\nthree\nfour\nFIVE from B\n'); await b.sync()
    await a.type(MINE)
    // The coordinator commits it, and the reply is lost.
    await a.sync({submit:async entry=>{ await w.deliver(a, entry); return {ok:false, code:'coordinator_offline'} }})
    const restore=cut(w)
    await restore()
    await a.feed()
    await end(w)
    kept(w, 'ONE from A', 'FIVE from B')
  },
  async B11(w, a, b){
    await b.type(ONE); await b.sync()
    await a.type(MINE); await a.type(MINE)
    await end(w)
    assert.ok(open(w).some(row=>row.change.fields.text===MINE))
  },
  // The second save of one typing is made on the values of the first: both are applied.
  async B12(w, a){
    await a.type('one\ntwo\nthree\nfour\nfive a\n', {text:T0})
    await a.type('one\ntwo\nthree\nfour\nfive a b\n', {text:'one\ntwo\nthree\nfour\nfive a\n'})
    await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).body.text, 'one\ntwo\nthree\nfour\nfive a b\n')
  },
  // A held answer to a resolve has its row of edits, so the repeat gets it although the note has moved since.
  async B13(w, a, b){
    await conflict(a, b)
    await b.type('ONE again from B\ntwo\nthree\nfour\nfive\n'); await b.sync()
    await a.resolve(openOnDevice(a), 'restore')
    const entry=a.outbox().at(-1)
    const first=await w.deliver(a, entry)
    assert.equal(first.outcome, 'held')
    await b.type(ONE); await b.sync()
    assert.deepEqual(await w.deliver(a, entry), first)
    await end(w)
    kept(w, 'ONE from A')
  },
  // Where a part of the held text has landed alone, the question may stay once more, and no line is lost.
  async B14(w, a, b){
    await b.type(ONE); await b.sync()
    await a.type(MINE); await a.type(MINE+'six from A\n'); await a.type(SIX)
    await end(w)
    assert.ok(open(w).length<=1)
    kept(w, 'six from A')
  },
  async B15(w, a, b){
    await b.type(ONE); await b.sync()
    await a.type(MINE); await a.remove(); await a.sync()
    await b.title('Plan B'); await b.sync()
    await a.remove(); await end(w)
    assert.equal(open(w).filter(row=>row.change.op==='delete').length, 1)
    kept(w, 'ONE from A')
  },
  async B16(w, a, b){
    await b.remove(); await b.sync()
    await a.feed()
    await a.undo()
    // The copy does not hold the text: it shows none as its own and takes no edit before the feed.
    assert.equal(a.row('A').bare, true)
    await assert.rejects(a.type('hello\n'))
    await end(w)
    assert.equal(note(w).body.text, T0)
  },
  async B17(w, a){
    const restore=cut(w)
    await restore()
    await a.sync()
    await a.type(SIX); await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).body.text, SIX)
  },
  async B18(w, a, b){
    await a.type(SIX)
    await b.remove(); await b.sync()
    await a.remove(); await a.undo()
    await end(w)
    kept(w, 'six from A')
  },
  // A held delete that goes out again after a restore takes no later text into itself.
  async B19(w, a, b){
    await b.title('Plan B'); await b.sync()
    const restore=cut(w)
    await a.remove(); await a.sync()
    await a.type(SIX); await a.sync()
    await restore()
    await end(w)
    assert.ok(reachable(w).includes('six from A'))
    assert.ok(open(w).filter(row=>row.change.op==='delete').every(row=>row.change.fields.text===undefined))
  },
  async B21(w, a, b){
    await b.remove(); await b.sync()
    await a.type(SIX); await a.send()
    await b.undo(); await b.sync()
    await a.remove(); await a.undo()
    await end(w)
    kept(w, 'six from A')
  },

  // A device that is only behind, and what only a device holds.
  async C_a1_behind_text(w, a){
    await a.type(SIX); await a.sync()
    await cut(w)()
    await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).body.text, SIX)
  },
  async C_a2_behind_all_fields(w, a){
    await a.type(SIX); await a.title('Plan A'); await a.edit('A', {op:'edit', fields:{pinned:true}}); await a.sync()
    await cut(w)()
    await a.type(SIX+'seven\n'); await end(w)
    kept(w, 'seven', 'Plan A')
  },
  async C_a3_behind_note_deleted_since(w, a){
    await a.remove(); await a.sync()
    await cut(w)()
    await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).status, 'deleted')
  },
  async C_a4_behind_edited_after_the_restore(w, a){
    await cut(w)()
    await a.sync(); await a.type(SIX); await a.sync()
    await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).body.text, SIX)
  },
  async C_a5_behind_and_then_types(w, a, b){
    await a.type(SIX); await a.sync()
    await cut(w)()
    await b.sync(); await b.type(ONE); await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).body.text, ONE)
  },
  async C_b_acknowledged_and_lost(w, a){
    const restore=cut(w)
    await a.type(SIX); await a.sync()
    await restore()
    await end(w)
    kept(w, 'six from A')
  },
  async C_c1_typed_back_to_an_earlier_text(w, a, b){
    await a.type(SIX); await a.sync(); await b.sync()
    const restore=cut(w)
    await a.type(T0); await a.sync()
    await restore()
    await end(w)
    assert.ok(note(w).body.text===T0 || open(w).some(row=>row.change.fields.text===T0))
  },
  async C_c2_typed_back_in_part(w, a){
    await a.type(SIX+'seven\n'); await a.sync()
    const restore=cut(w)
    await a.type(SIX); await a.sync()
    await restore()
    await end(w)
    assert.ok(note(w).body.text===SIX || open(w).some(row=>row.change.fields.text===SIX))
  },
  async C_c3_undeleted_after_the_backup(w, a){
    await a.remove(); await a.sync()
    const restore=cut(w)
    await a.undo(); await a.sync()
    await restore()
    await end(w)
    assert.ok(note(w).status==='known' || open(w).length>0)
  },
  async C_d1_title_only_here(w, a){
    const restore=cut(w)
    await a.title('Plan A'); await a.sync()
    await restore()
    await end(w)
    kept(w, 'Plan A')
  },
  async C_d2_pin_only_here(w, a){
    const restore=cut(w)
    await a.edit('A', {op:'edit', fields:{pinned:true}}); await a.sync()
    await restore()
    await end(w)
    assert.ok(note(w).body.pinned===true || open(w).some(row=>row.change.fields.pinned===true))
  },
  async C_d3_pin_that_was_set_once_before(w, a){
    await a.edit('A', {op:'edit', fields:{pinned:true}}); await a.sync()
    await a.edit('A', {op:'edit', fields:{pinned:false}}); await a.sync()
    const restore=cut(w)
    await a.edit('A', {op:'edit', fields:{pinned:true}}); await a.sync()
    await restore()
    await end(w)
    assert.ok(note(w).body.pinned===true || open(w).some(row=>row.change.fields.pinned===true))
  },
  async C_d4_new_title_beside_an_old_text(w, a, b){
    await b.type(SIX); await b.sync()
    const restore=cut(w)
    // A has not fed B's text: its copy holds the old one beside the new title.
    await a.title('Plan A'); await a.send()
    await restore()
    await end(w)
    kept(w, 'Plan A', 'six from A')
  },
  async C_e1_with_break_1(w, a){
    const restore=cut(w)
    await a.type(SIX); await a.sync()
    await restore()
    await a.type(SIX.replace('one', 'ONE'))
    await a.feed()
    await a.type(SIX.replace('one', 'ONE').replace('two', 'TWO'))
    await end(w)
    kept(w, 'six from A', 'TWO')
  },
  async C_e7_with_break_7(w, a, b){
    await b.type(ONE); await b.sync()
    const restore=cut(w)
    await a.type(MINE); await a.sync()
    await a.type('ONE from A, more\ntwo\nthree\nfour\nfive\n', {text:MINE})
    await restore()
    await end(w)
    assert.equal(open(w).length, 1)
    kept(w, 'ONE from A, more')
  },
  async C_f_two_restores(w, a){
    await a.type(SIX); await a.sync()
    const restore=cut(w)
    await a.type(SIX+'seven\n'); await a.sync()
    await restore(); await a.sync()
    await restore()
    await end(w)
    kept(w, 'six from A', 'seven')
  },
  async C_g_old_deletion(w, a, b){
    await a.remove(); await a.sync(); await b.sync()
    await a.undo(); await a.sync()
    await cut(w)()
    await end(w)
    assert.equal(note(w).status, 'known')
    assert.deepEqual(open(w), [])
  },
  async H1_receipt_of_the_new_line(w, a){
    const restore=cut(w)
    await a.title('Plan A'); await a.sync()
    await restore()
    await a.type(SIX); await a.send()
    await cut(w)()
    await end(w)
    kept(w, 'six from A')
  },
  // The copy of B was behind A's when the backup was made. The product's feed has no short answer to force here.
  async H2_answer_cut_short(w, a, b){
    await a.title('Plan A'); await a.sync()
    await a.type(T0+'x\n'); await a.sync()
    const restore=cut(w)
    await a.type(SIX); await a.sync(); await b.sync()
    await restore()
    await end(w, [b])
    kept(w, 'six from A')
    return [b]
  },
  async H3_two_restores_receipt_lost_with_the_first(w, a){
    const restore=cut(w)
    await restore()
    await a.type(SIX); await a.send()
    await a.remove(); await a.send()
    await a.undo()
    await restore()
    await a.feed()
    await end(w)
    kept(w, 'six from A')
  },
  async H4_backup_older_than_the_last_restore(w, a, b){
    const old=cut(w)
    await old(); await a.sync(); await b.sync()
    await old(); await a.sync()
    await a.type(SIX); await a.sync()
    await end(w)
    kept(w, 'six from A')
  },
  async H5_receipt_lost(w, a){
    const restore=cut(w)
    await a.type(SIX)
    await w.deliver(a, a.outbox()[0])
    await restore()
    await end(w)
    kept(w, 'six from A')
  },
  async H6_fed_device_alone(w, a, b){
    const restore=cut(w)
    await a.type(SIX); await a.sync(); await b.sync()
    await restore()
    await end(w, [b])
    kept(w, 'six from A')
    return [b]
  },
  async H7_merged_reply_without_the_feed(w, a, b){
    await b.type(SIX); await b.sync()
    const restore=cut(w)
    await a.type(T0.replace('one', 'ONE')); await a.send()
    await restore()
    await end(w, [a])
    kept(w, 'ONE', 'six from A')
    return [a]
  },
  async H8_held_row_resolved_on_the_lost_host(w, a, b){
    await conflict(a, b)
    const restore=cut(w)
    await a.resolve(openOnDevice(a), 'restore'); await a.sync(); await b.sync()
    await restore()
    await end(w)
    kept(w, 'ONE from A')
  },
  async H9_enrolled_again(w, a, b){
    await a.type(SIX); await a.sync()
    await cut(w)()
    await w.newDeviceId(b)
    await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).body.text, SIX)
  },
  async H10_note_the_new_host_lacks(w, a){
    const restore=cut(w)
    await a.edit('N', {op:'create', fields:{text:'new note\n', title:'N'}}); await a.sync()
    await restore()
    await end(w)
    kept(w, 'new note')
  }
}
// B9 needs a third device that has taken no feed.
const fresh=async w=>{
  const [, , d]=w.devices
  await d.store.commit({rows:[], outbox:[], cursor:0, key:null, line:null})
  await d.boot()
}

// ---------------------------------------------------------------- the cases of directed3.mjs
const named={
  async R1_undo_names_the_text(w, a){
    const restore=cut(w)
    await a.type(SIX); await a.sync()
    await restore()
    await a.remove(); await a.feed(); await a.undo()
    await end(w)
    kept(w, 'six from A')
  },
  async R1_undo_after_the_delete_was_sent(w, a){
    const restore=cut(w)
    await a.type(SIX); await a.sync()
    await restore()
    await a.remove(); await a.send(); await a.undo()
    await end(w)
    kept(w, 'six from A')
  },
  async R1_title_of_a_fed_tombstone(w, a){
    const restore=cut(w)
    await a.title('Plan A'); await a.remove(); await a.sync()
    await restore()
    await a.feed(); await a.undo()
    await end(w)
    kept(w, 'Plan A')
  },
  async R1_undo_of_a_known_note_asks_nothing(w, a){
    await a.type(SIX); await a.sync()
    await a.remove(); await a.undo()
    await end(w)
    assert.deepEqual(open(w), [])
    assert.equal(note(w).body.text, SIX)
  },
  async R2_restore_over_a_newer_body(w, a, b){
    await b.type(ONE); await b.sync()
    await b.remove(); await b.sync()
    await a.type(MINE); await a.send()
    await a.remove(); await a.send()
    await a.undo()
    await end(w)
    kept(w, 'ONE from B', 'ONE from A')
  },
  async R3_undo_twice_on_a_held_restore(w, a){
    const back=()=>a.edit('A', {op:'restore', fields:{title:'Plan A'}})
    await back(); await a.send()
    await a.remove(); await a.send()
    await back()
    await end(w)
    kept(w, 'Plan A')
  },
  async R0_second_delete_holds_a_text(w, a, b){
    await b.title('Plan B'); await b.sync()
    await a.remove(); await a.sync()
    await b.type(ONE); await b.sync()
    await a.type(MINE); await a.remove(); await a.undo()
    await end(w)
    kept(w, 'ONE from A')
  },
  async R4_a_field_it_was_not_made_on(w, a, b){
    await b.title('Plan B'); await b.type(ONE); await b.sync()
    await a.title('Plan A'); await a.type(MINE); await a.send()
    await a.edit('A', {op:'edit', fields:{title:'Plan A', text:SIX}}, {title:'Plan A'})
    await end(w)
    kept(w, 'ONE from A', 'six from A')
  },
  async R5_the_undo_itself_was_lost(w, a){
    await a.title('Plan A'); await a.sync()
    await a.remove(); await a.sync()
    const restore=cut(w)
    await a.undo(); await a.sync()
    await restore()
    await end(w)
    assert.ok(note(w).status==='known' || open(w).some(row=>row.change.op==='restore'))
  },
  async R6_new_from_a_held_delete_with_a_text(w, a, b){
    await b.type(ONE); await b.sync()
    await a.type(MINE); await a.remove(); await a.sync()
    await a.resolve(openOnDevice(a), 'new')
    await end(w)
    assert.ok(w.view.rows('notes').some(row=>row.id!=='A' && row.body.text===MINE))
  },
  async R6_new_from_a_held_title(w, a, b){
    await b.title('Plan B'); await b.sync()
    await a.title('Plan A'); await a.sync()
    await a.resolve(openOnDevice(a), 'new')
    await end(w)
    assert.ok(w.view.rows('notes').some(row=>row.id!=='A' && row.title==='Plan A' && row.body.text===T0))
  },
  async R7_choice_while_an_edit_waits(w, a, b){
    await conflict(a, b)
    const question=openOnDevice(a)
    await a.type(MINE+'more\n', {text:MINE})
    await assert.rejects(a.resolve(question, 'restore'))
    await end(w)
    kept(w, 'ONE from A', 'more')
  }
}

test('every directed case of the second reader (breaks 1 to 19) runs over the real code and ends as Contract 4G says',
  async t=>{
    for(const [name,body] of Object.entries(breaks)){
      await t.test(name, ()=>run(name==='B9'
        ? async(w, a, b)=>{ await fresh(w); await body(w, a, b) }
        : body, {devices:name==='B9' ? 3 : 2}))
    }
  })

test('the fixed cases of directed3.mjs, by name: R1_undo_names_the_text to R7, each passes', async t=>{
  for(const [name,body] of Object.entries(named)) await t.test(name, ()=>run(body))
})

// Seed 69 of the rounds with restores, cut short: the owner deletes a note before the device has taken the restore.
test('seed 69: a line that only the device has, deleted before the restore was taken, comes back with the undo',
  ()=>run(async(w, a)=>{
    const restore=cut(w)
    await a.type(SIX); await a.sync()
    await restore()
    await a.remove(); await a.sync()
    await a.resolve(openOnDevice(a), 'restore'); await a.sync()
    await a.undo()
    await end(w)
    kept(w, 'six from A')
  }))

// ---------------------------------------------------------------- a held delete keeps what was deleted
// A has a line that only it holds, and deletes the note before it has taken the restore.
async function deletedUnseen(w, a){
  const restore=cut(w)
  await a.type(SIX); await a.sync()
  await restore()
  await a.remove()
  return restore
}
const openDelete=w=>open(w).find(row=>row.change.op==='delete')

test('a line that only the device has, deleted before the restore was taken: it stands in the open held delete, new makes a note with it, and discard alone gives it up for good',
  async()=>{
    await run(async(w, a)=>{
      await deletedUnseen(w, a); await a.sync()
      assert.equal(openDelete(w)?.change.fields.text, SIX)
      await a.resolve(openOnDevice(a), 'new'); await end(w)
      assert.ok(w.view.rows('notes').some(row=>row.id!=='A' && row.body.text===SIX))
    })
    await run(async(w, a)=>{
      await deletedUnseen(w, a); await a.sync()
      await a.resolve(openOnDevice(a), 'discard'); await a.sync()
      await a.remove(); await a.sync(); await a.undo(); await end(w)
      assert.ok(!reachable(w).includes('six from A'))
    })
  })

test('the coordinator falls back a second time between the receipt of a held delete and the feed: the line stands in the question that goes out again',
  ()=>run(async(w, a)=>{
    const restore=await deletedUnseen(w, a)
    await a.send()
    await restore()
    await end(w)
    assert.equal(openDelete(w)?.change.fields.text, SIX)
  }))

// ---------------------------------------------------------------- the random rounds
const sets={}
const oneLine=()=>sets.one??=rounds(1, 2000)
const restored=()=>sets.restores??=rounds(1, 2000, {restores:true, behind:true})
const seedsOf=found=>[...new Set(found.map(each=>each.seed))]
const told=found=>'seeds '+seedsOf(found).join(' ')+'\n'+JSON.stringify(found.slice(0,3))
const textLost=found=>found.map(({seed, device, line})=>'seed '+seed+' '+device+' '+line).join('\n')

test('2,000 random rounds on one line, with fixed seeds: no text is lost, the copies are equal once every outbox is empty and every feed is taken, a repeat gets its first answer, and no two open held rows of one queue stand where one was made on the other',
  async()=>{
    const {lost, violations}=await oneLine()
    assert.equal(lost.length, 0, textLost(lost))
    assert.equal(violations.length, 0, told(violations))
  })

test('2,000 random rounds with restores of the coordinator and a device that is only behind: no text is lost, and a device that is only behind asks nothing',
  async()=>{
    const {lost, violations}=await restored()
    assert.equal(lost.length, 0, textLost(lost))
    assert.equal(violations.length, 0, told(violations))
  })

test('a text counts as lost when a line that a device typed stands in no note, in no open held row and in no body that op restore brings back, and the owner never chose to drop it: the checker says so with the seed, the device and the line',
  async()=>{
    const w=await createWorld()
    const [a, b]=w.devices
    const typed=new Map([['w1#','D0'], ['w2#','D1']]), given=new Map()
    const lost=()=>lostLines(w, 7, typed, given)
    await a.type(T0+'w1#\n'); await a.sync()
    await b.sync(); await b.type(T0+'w1#\nw2#\n'); await b.sync()
    assert.deepEqual(lost(), [], 'in a note')
    await a.sync(); await a.remove(); await a.sync()
    assert.deepEqual(lost(), [], 'in the body that op restore brings back')
    await a.undo(); await a.sync()
    await a.type(T0); await a.sync()
    assert.deepEqual(lost(), [{seed:7, device:'D0', line:'w1#', where:'only in the history'},
      {seed:7, device:'D1', line:'w2#', where:'only in the history'}])
    // The owner chose to drop it.
    given.set('w1#', new Set(['D0']))
    assert.deepEqual(lost().map(each=>each.line), ['w2#'])
    await b.sync(); await b.type(T0+'w3#\n'); await a.type(T0+'w4#\n'); await a.sync(); await b.sync()
    typed.clear(); typed.set('w3#','D1')
    assert.deepEqual(lost(), [], 'in an open held row')
    await w.journal.close()
  })

test('a text lost stays under 0.01% of the rounds without a restore of the coordinator and under 0.02% with one, and the seeds are printed',
  async t=>{
    for(const [name,set,ceiling] of [['without a restore', await oneLine(), 0.0001], ['with restores', await restored(), 0.0002]]){
      const seeds=seedsOf(set.lost)
      t.diagnostic(name+': '+seeds.length+' of 2000 rounds lost a text'+(seeds.length ? ', seeds '+seeds.join(' ') : ''))
      assert.ok(seeds.length/2000<ceiling, name+': seeds '+seeds.join(' '))
    }
  })

test('the whole file runs in under two minutes without a browser and without the lock', ()=>{
  assert.ok(performance.now()-started<120000)
})

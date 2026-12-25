// The durable record of a run that needs a person, and its rules (Contract H). Every function is synchronous
// over a view of Contract J and writes nothing: its caller appends the entries and changes it returns.
import {
  classes,
  doors,
  actorKey,
  fromConnection,
  chatApprovalName,
  chatApprovalOf,
  approvedForComputer,
  approvedForSite,
  siteOf
} from './engine-contract.js'
import {canonical, sha} from './engine-identity.js'

const surfaces = {coordinator: {via: 'app', proof: 'os-prompt'}, web: {via: 'portal', proof: 'passport-session'}}
const decisions = {
  press: ['approve', 'decline'],
  'save-discard': ['save', 'discard'],
  choose: ['choose', 'decline'],
  answer: ['answer', 'decline'],
  open: ['approve', 'decline']
}
// The decisions that let something go, and so need every file of the card to have been shown.
const lets = ['approve', 'save', 'choose']
const tables = {
  note: 'notes',
  media: 'media',
  universe: 'universes',
  'universe-entry': 'universes',
  automation: 'automations',
  chat: 'chats',
  file: 'files',
  schedule: 'schedules',
  goal: 'goals'
}
const system = {kind: 'luma', id: 'none', label: 'none'}

const refuse = (code, at = null) => ({ok: false, code, at, entries: []})
const ownerSurface = r => Object.hasOwn(surfaces, r.kind) && r.account.standing === 'owner' && r.origin === 'none'
// A provider's prompt and the card of a person's step are never replaced. A draft's card is never stale, and only a
// Save over a note that moved replaces it.
const fixed = record =>
  record.class === 'save' ||
  record.class === 'provider-prompt' ||
  (record.class === 'question' && record.control === 'answer')
const headOf = ({run, step, operation}) => ({run, step, operation})
const closed = (record, how) => ({type: 'handoff.closed', ...headOf(record), handoff: record.id, how})
const draftOf = record => record.pinned.find(pin => pin.kind === 'draft')?.id
const parsed = (view, textId) => {
  const text = textId ? view.text(textId)?.text : null
  return text ? JSON.parse(text) : null
}

export function createHandoffs({clock, access, presence, newId}) {
  const textRow = (text, author) => {
    const id = newId('text_'),
      bytes = Buffer.from(text)
    return {table: 'texts', id, value: {id, author, text, bytes: bytes.length, sha: sha(bytes)}}
  }

  function raise(view, handoff) {
    const {run, step, operation, reason, target, digest, pinned, decline, prompt, expires, control, candidates} =
      handoff
    if (!classes.includes(handoff.class)) return refuse('invalid_input', 'class')
    // A draft has one card for as long as it is open.
    if (handoff.class === 'save') {
      const draft = draftOf(handoff)
      // A card that is being replaced is not the standing one.
      const standing = view
        .waiting({})
        .find(record => record.class === 'save' && draftOf(record) === draft && record.id !== handoff.id)
      if (draft && standing) return {ok: true, handoff: standing.id, entries: [], changes: []}
    }
    // An ambiguity is a choice among candidates that the engine found. Without them the owner is asked.
    const bare = handoff.class === 'ambiguity' && !candidates?.length
    const card = textRow(canonical(handoff.card), system)
    const listed = candidates?.length ? textRow(canonical(candidates), system) : null
    const id = newId('hand_')
    const entries = [
      {
        type: 'handoff.raised',
        run,
        step,
        operation,
        handoff: id,
        class: bare ? 'question' : handoff.class,
        reason,
        target,
        digest,
        card: card.id,
        pinned,
        candidates: listed?.id ?? null,
        decline,
        prompt,
        expires,
        control,
        private: handoff.private,
        answerers: bare ? 'owner' : handoff.answerers
      }
    ]
    return {ok: true, handoff: id, entries, changes: listed ? [card, listed] : [card]}
  }

  // A device answers only the card of a run that it asked for itself, with no connection behind the run or the card.
  const ownRun = (view, record, asked, {id}) => {
    const by = view.run(record.run).requester
    return by.kind === 'device' && by.id === id && !fromConnection(by) && !fromConnection(asked.requester)
  }

  // Contract 6.5: a member answers from the own web workspace a card of the own account.
  const memberSurface = r => r.kind === 'web' && r.account.standing === 'member' && r.origin === 'none'

  // Who may answer this record: needs_person or not_found, else null.
  function refusedFor(view, record, asked, {requester, channel, decision}) {
    if (requester.kind === 'connection') {
      if (actorKey(asked.requester) !== actorKey(requester)) return 'not_found'
      const own =
        decision === 'choose' &&
        record.class === 'ambiguity' &&
        record.answerers === 'asker' &&
        doors.includes(channel.via)
      return own ? null : 'needs_person'
    }
    const surface =
      requester.kind === 'device'
        ? channel.via === 'device' && ownRun(view, record, asked, requester)
        : (ownerSurface(requester) || memberSurface(requester)) && surfaces[requester.kind].via === channel.via
    return surface && requester.account.id === asked.account && access.may(requester, 'answer') ? null : 'needs_person'
  }

  function answer(view, answer) {
    const {handoff, digest, decision, choice, text, shown, requester, channel} = answer
    const record = view.handoff(handoff)
    if (!record) return refuse('not_found')
    const asked = view.operation(record.operation)
    const barred = refusedFor(view, record, asked, answer)
    if (barred) return refuse(barred)
    if (record.state === 'expired') return refuse('expired')
    if (record.state === 'replaced' || record.state === 'withdrawn' || record.digest !== digest)
      return refuse('card_changed')
    // The decision that stands is the record's. Nothing is written again.
    if (record.state === 'answered') return {ok: true, handoff, first: false, entries: [], changes: []}
    if (clock.now() > record.expires) return refuse('expired')
    if (!decisions[record.control]?.includes(decision)) return refuse('invalid_input', 'decision')

    const card = parsed(view, record.card)
    if (lets.includes(decision) && !(card?.files ?? []).every(file => shown?.includes(file.sha)))
      return refuse('card_changed')
    if (decision === 'choose') {
      const listed = [
        ...(parsed(view, record.candidates) ?? []).map(item => item.source?.id),
        ...(card?.choices ?? []).map(item => item.id)
      ]
      if (typeof choice !== 'string' || !listed.includes(choice)) return refuse('invalid_input', 'choice')
    }
    if (decision === 'answer' && !(typeof text === 'string' && text)) return refuse('invalid_input', 'text')
    // Contract 6.8: Approve for this chat is the Save or the Approve of the card with the choice 'chat'. Only the
    // owner gives it, and only on a card of the owner's own turn that names an action it can cover. A card with a
    // connection behind it, which needs the proof of presence, is never one.
    const forChat = decision !== 'choose' && choice === 'chat'
    const allows = forChat && lets.includes(decision) ? chatApprovalOf(view, asked) : null
    if (forChat && !(allows && requester.account.standing === 'owner' && card?.forChat === allows))
      return refuse('invalid_input', 'choice')

    // A connection's card takes the owner's presence. A connection's own choice does not, and neither does an answer
    // in the program's own window: channel.answeredIn names that program, and only hub/connector-asked.js sets it.
    let proofClass = 'none'
    if (requester.kind !== 'connection' && fromConnection(asked.requester) && !channel.answeredIn) {
      if (channel.proof !== surfaces[requester.kind].proof) return refuse('needs_person')
      // The port hears what is answered, so that a proof given for one card counts for no other.
      const present = presence.check(channel, {handoff, digest, decision})
      if (!present.ok) return refuse('needs_person')
      proofClass = present.proofClass
    }

    const sealed = decision === 'answer' ? textRow(text, requester.author) : null
    const {kind, id, account, machine, grant, origin} = requester
    const by = {kind, id, account: account.id, machine, grant, origin}
    const site = allows && approvedForSite(allows) ? siteOf(JSON.parse(view.text(asked.input).text).address) : null
    const approval = allows
      ? {
          type: 'setting',
          name: chatApprovalName(view.run(record.run).chat),
          value: {
            actions: [allows],
            at: clock.now(),
            by,
            ...(approvedForComputer(allows) && {machine: asked.target.id}),
            ...(site && {site})
          }
        }
      : null
    return {
      ok: true,
      handoff,
      first: true,
      entries: [
        {
          type: 'handoff.answered',
          ...headOf(record),
          handoff,
          decision,
          digest,
          by,
          surface: channel.via,
          proofClass,
          choice: decision === 'choose' || (card?.ai && choice !== 'chat') ? choice : null,
          text: sealed?.id ?? null,
          ...(channel.answeredIn && {answeredIn: channel.answeredIn})
        },
        ...(approval ? [approval] : [])
      ],
      changes: sealed ? [sealed] : []
    }
  }

  function withdraw(view, handoff, how) {
    const record = view.handoff(handoff)
    return {entries: record?.state === 'open' ? [closed(record, how)] : []}
  }

  // The runs that stand at waiting on this card. A finished run is never one of them, and neither is that of a save
  // that a refusal left blocked, although it still waits on the card. For a draft's card, a run that another card
  // holds, one that does not close with this one, is left to that card.
  function waitingRuns(view, record, closing) {
    const waits = run => view.run(run)?.state === 'waiting'
    if (record.class !== 'save') return waits(record.run) ? [record.run] : []
    const held = run => view.waiting({run}).some(other => other.id !== record.id && !closing.includes(other.id))
    const saves = view.saves(draftOf(record)).map(save => save.run)
    return [record.run, ...saves].filter(run => waits(run) && !held(run))
  }

  function expire(view) {
    const now = clock.now()
    // A provider's prompt is closed by its driver, which also answers the provider.
    const due = view.waiting({}).filter(record => record.class !== 'provider-prompt' && now > record.expires)
    const closing = due.map(record => record.id)
    return {
      entries: due.map(record => closed(record, 'expired')),
      runs: [...new Set(due.flatMap(record => waitingRuns(view, record, closing)))]
    }
  }

  function replace(view, handoff, card) {
    const record = view.handoff(handoff)
    if (record.state !== 'open' || (fixed(record) && record.class !== 'save'))
      return {handoff, entries: [], changes: []}
    const made = raise(view, {...record, ...card})
    return {handoff: made.handoff, entries: [closed(record, 'replaced'), ...made.entries], changes: made.changes}
  }

  function closeOf(view, connectionId) {
    const open = view.waiting({connection: connectionId}).filter(record => record.class !== 'save')
    return {
      entries: open.map(record => closed(record, 'withdrawn')),
      runs: [...new Set(open.flatMap(record => waitingRuns(view, record, [])))]
    }
  }

  // A pinned route is not in the view: the gate judges it at the press.
  function moved(view, pin) {
    if (pin.kind === 'draft') {
      const draft = view.draft(pin.id)
      return !draft || draft.closed !== null || draft.patchDigest !== pin.sha
    }
    if (pin.revision === null) return false
    if (pin.kind === 'diagram')
      return (
        view.rows('notes').find(note => note.body.diagrams.some(diagram => diagram.id === pin.id))?.revision !==
        pin.revision
      )
    return Object.hasOwn(tables, pin.kind) && view.row(tables[pin.kind], pin.id)?.revision !== pin.revision
  }

  // A run opened or steered in the chat after the card was raised, or a row that the card did not pin. A run
  // without a chat moves with its own steers. The order is the journal's: times are never compared.
  function chatMoved(view, record) {
    const run = view.run(record.run)
    if (run.chat === null) return run.steers.some(steer => steer.seq > record.seq)
    return (
      view.chat(run.chat).revision > record.seq ||
      (!record.pinned.some(pin => pin.kind === 'chat' && pin.id === run.chat) && view.row('chats', run.chat) !== null)
    )
  }

  function stale(view, handoff) {
    const record = view.handoff(handoff)
    if (record?.state !== 'open' || fixed(record)) return false
    return record.pinned.some(pin => moved(view, pin)) || chatMoved(view, record)
  }

  // Both owner surfaces see every card of the account. Anyone else sees those of its own operations.
  function waiting(view, requester) {
    const all = ownerSurface(requester)
    return view.waiting({}).filter(record => {
      const asked = view.operation(record.operation)
      return all ? asked.account === requester.account.id : actorKey(asked.requester) === actorKey(requester)
    })
  }

  return {raise, answer, withdraw, expire, replace, closeOf, stale, waiting}
}

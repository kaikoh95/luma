// @ts-check
// Contract 5.18, 4: saved workflows, goals and schedules behind the product port (Contract M). It writes nothing
// itself: change answers the rows. Every change of a row goes through command of hub/automation-rows.js, and nothing
// here starts a run or reaches a model, a machine or the network.
import {isDeepStrictEqual} from 'node:util'
import {command, marksChange} from './automation-rows.js'
import {limits} from './engine-contract.js'
import {patchDigest, sha} from './engine-identity.js'
import {bodyAt} from './engine-products.js'
import {choiceOf} from './provider-choices.js'
import {createIndex, termsOf} from './universe-index.js'
import {toldOf} from './universe-walk.js'
import {writtenIn} from './universe-home.js'
import {definitionOf, drawnFrom, removedSteps} from './workflow-definition.js'

const tables = {automation: 'automations', schedule: 'schedules', goal: 'goals'}
const day = 86400000

const no = (code, more = {}) => ({ok: false, code, ...more})
const live = row => !!row && row.status !== 'deleted'
const rowChange = (table, value) => ({table, id: value.id, value})

// -> null, or why no drawing holds these steps (Contract 5.18, 1). drawnFrom names step n 'step<n>'.
function undrawable(steps) {
  const made = definitionOf({
    id: 'draft',
    revision: 1,
    name: '',
    mode: 'drawn',
    prompt: '',
    drawn: drawnFrom(steps)
  })
  if (made.ok) return null
  const named = /** @type {string[]} */ (made.at).map(id => /^step(\d+)$/.exec(id)?.[1]).find(n => n !== undefined)
  return {code: 'invalid_input', at: named === undefined ? 'steps' : 'steps.' + named, say: made.say}
}

// A row holds what definitionOf makes of its own drawing, and of nothing else.
function drifted(row) {
  const {was, ...body} = row.body
  const made = definitionOf({
    id: row.id,
    revision: row.revision,
    name: row.title,
    mode: body.mode,
    prompt: body.mode === 'instructions' ? body.nodes[0]?.instructions : (body.shared ?? ''),
    drawn: body.drawn
  })
  if (!made.ok) return true
  const {was: none, ...fresh} = /** @type {{was: null}} */ (made.body)
  return !isDeepStrictEqual(body, fresh)
}

// A schema cannot send null, so an empty field stands for none.
const empty = value => value === '' || value === 0 || (!!value && !Object.keys(value).length)
const pinOf = pin => (empty(pin) ? null : {model: null, effort: null, mode: null, ...pin})
const budgetOf = budget => (empty(budget) ? null : {calls: null, input: null, output: null, ...budget})

function normalised(action, input) {
  const made = {...input}
  if (action === 'schedules.change' && made.template) {
    const {pin, budget, ...template} = made.template
    made.template = {
      ...template,
      ...(pin === undefined ? {} : {pin: pinOf(pin)}),
      ...(budget === undefined ? {} : {budget: budgetOf(budget)})
    }
  }
  if (action !== 'goals.change') return made
  if (made.pin !== undefined) made.pin = pinOf(made.pin)
  if (made.budget !== undefined) made.budget = budgetOf(made.budget)
  for (const name of ['evidence', 'deadline', 'automation']) if (empty(made[name])) made[name] = null
  return made
}

// What a start would miss, told from rows and settings alone (Contract O, WHAT A WORKFLOW IS OPENED WITH).
export function missing(view, id, body) {
  const choices = view.text('text_choices')
  const own = choices ? JSON.parse(choices.text).machine : null
  const found = []
  for (const node of body.nodes) {
    if (node.kind !== 'step') continue
    const machine = node.machine === 'mac' ? own : node.machine
    if (node.machine !== 'mac' && view.setting('machine_removed.' + node.machine))
      found.push({node: node.id, what: 'machine'})
    if (node.provider) continue
    const {pin} = choiceOf(view, {feature: 'goals', chat: null, automation: id, machine, purpose: 'machine-run'})
    if (!pin || (node.machine !== 'mac' && pin.machine !== node.machine)) found.push({node: node.id, what: 'provider'})
  }
  return found
}

/** @typedef {(view: any, ask: object) => {ok: boolean, code?: string, at?: unknown}} Drawn */

/** @param {{clock: {now(): number}, offered: string[], drawn?: Drawn | null, index?: any}} options */
export function automationsKind({clock, offered, drawn = null, index = createIndex()}) {
  const commits = ['workflows.save', 'workflows.activate', 'workflows.choose', 'schedules.change', 'goals.change']
  const item = (view, {kind, id}) => (Object.hasOwn(tables, kind) ? (view.row(tables[kind], id) ?? null) : null)

  function at(view, {kind, id, revision}) {
    const row = item(view, {kind, id})
    if (!row || revision === undefined || revision === null || revision === row.revision) return row
    const found = bodyAt(view, {kind, id, revision})
    return found && {...row, ...found}
  }

  const draftRow = (view, id) => {
    const row = view.row('drafts', id)
    return live(row) && row.body.steps ? row : null
  }

  // ---------------------------------------------------------------- precheck
  function precheck(view, {row, input, target, requester}) {
    const fail = (code, more = {}) => no(code, {place: null, candidates: [], at: null, ...more})
    if (row.id === 'automations.draft') {
      if (input.automation !== undefined) {
        const held = view.row('automations', input.automation)
        if (!live(held)) return fail('not_found')
        if (input.base_revision !== held.revision) return fail('stale_revision')
      }
      const refused = undrawable(input.steps)
      return refused ? fail(refused.code, refused) : {ok: true}
    }
    if (row.id === 'automations.check' && input.draft !== undefined) {
      const draft = draftRow(view, input.draft)
      if (!draft) return fail('not_found')
      return clock.now() > draft.body.expires ? fail('expired') : {ok: true}
    }
    if (commits.includes(row.id)) {
      // The base of the call stands as the revision of the target (Contract O).
      const answer = judge(view, {
        action: row.id,
        input,
        requester,
        account: requester.account.id,
        base: target.revision ?? null,
        operation: 'precheck'
      })
      return answer.ok ? {ok: true} : fail(answer.code, {at: answer.at ?? null})
    }
    if (!['automations.read', 'automations.check', 'automations.run'].includes(row.id)) return {ok: true}
    const held = view.row('automations', input.automation)
    if (!live(held)) return fail('not_found')
    // A read names an earlier revision on purpose.
    if (row.id === 'automations.read')
      return at(view, {...target, kind: 'automation'}) ? {ok: true} : fail('stale_revision')
    if (row.id !== 'automations.run') return {ok: true}
    if (target.revision !== null && target.revision !== held.revision) return fail('stale_revision')
    const removed = removedSteps(held.body)
    // A refusal's sentences are fixed ones, so the one that names the step goes as the value of the field.
    if (removed) return fail('invalid_input', {at: removed.say})
    return drifted(held) ? fail('invalid_input', {at: 'automation'}) : {ok: true}
  }

  // ---------------------------------------------------------------- reads
  const given = (row, value, kind = 'automation') => ({
    kind,
    author: row.draftedBy ?? row.author,
    at: clock.now(),
    value,
    source: {kind: row.kind, id: row.id, revision: row.revision, sha: sha(row.body)},
    restrictedTo: row.restrictedTo,
    partial: false,
    omitted: 0,
    sources: []
  })
  const one = (row, value) => ({
    ok: true,
    data: [given(row, value)],
    omitted: 0,
    cursor: null,
    evidence: {kind: 'revision', ref: row.id, sha: sha(row.body)}
  })

  function list(view, {input, allowed}) {
    let start = 0
    if (input.cursor !== undefined) {
      const form = /^p1\.(\d{1,9})$/.exec(input.cursor)
      if (!form) return no('invalid_input', {at: 'cursor'})
      start = Number(form[1])
    }
    const found = view
      .rows('automations')
      .filter(row => live(row) && allowed(row))
      .sort((a, b) => a.title.localeCompare(b.title, 'en') || (a.id < b.id ? -1 : 1))
    const data = []
    let size = 2
    for (const row of found.slice(start)) {
      const next = given(row, {title: row.title})
      size += JSON.stringify(next).length + 1
      if (data.length && size > limits.page) break
      data.push(next)
    }
    const omitted = Math.max(0, found.length - start - data.length)
    return {
      ok: true,
      data,
      omitted,
      cursor: omitted ? 'p1.' + (start + data.length) : null,
      evidence: {kind: 'digest', ref: 'automations', sha: sha(data.map(found => found.source))}
    }
  }

  function readOne(view, {input, allowed}) {
    const row = view.row('automations', input.automation)
    if (!live(row) || !allowed(row)) return no('not_found')
    const old = at(view, {kind: 'automation', id: row.id, revision: input.revision})
    if (!old) return no('stale_revision')
    const {nodes, arrows, shared} = old.body
    return one(old, {title: old.title, nodes, arrows, shared, author: old.author, draftedBy: old.draftedBy})
  }

  const stepsOf = body =>
    body.nodes
      .filter(node => node.kind === 'step' || node.kind === 'human')
      .map(({title, machine, provider, instructions, needs}) => ({title, machine, provider, instructions, needs}))

  // The dry run: what a start would take, and why it would be refused.
  function checked(view, id, body, digest, fresh) {
    const refused = !fresh.ok
    return {
      steps: refused ? [] : stepsOf(body),
      refused: refused ? fresh.say : null,
      at: refused ? fresh.at : null,
      missing: refused ? [] : missing(view, id, body),
      digest
    }
  }

  function check(view, {input, allowed}) {
    const draft = input.draft === undefined ? null : draftRow(view, input.draft)
    const row = draft ?? view.row('automations', input.automation)
    if (!live(row) || !allowed(row)) return no('not_found')
    const made = definitionOf({
      id: row.id,
      revision: row.revision,
      name: row.title,
      mode: draft ? 'drawn' : row.body.mode,
      prompt: draft ? '' : (row.body.shared ?? ''),
      drawn: draft ? drawnFrom(draft.body.steps) : row.body.drawn
    })
    // A workflow of instructions alone has no drawing to refuse.
    const fresh = !draft && row.body.mode === 'instructions' ? {ok: true} : made
    const body = draft ? (made.ok ? made.body : null) : row.body
    const removed = body && removedSteps(body)
    return one(
      row,
      checked(view, row.id, body, draft ? draft.body.digest : sha(row.body), removed ? {ok: false, ...removed} : fresh)
    )
  }

  // The goals or the schedules that the reader may read: one, those that the words find, or all of them by title.
  const listOf =
    table =>
    (view, {input, allowed}) => {
      let start = 0
      if (input.cursor !== undefined) {
        const form = /^p1\.(\d{1,9})$/.exec(input.cursor)
        if (!form) return no('invalid_input', {at: 'cursor'})
        start = Number(form[1])
      }
      const one = input.goal ?? input.schedule
      let hits = /** @type {Map<string, {score: number}> | null} */ (null)
      if (input.text !== undefined) {
        index.fresh(view)
        hits = index.search(termsOf(input.text), {partial: true}).hits
      }
      const score = row => hits?.get(table + '/' + row.id)?.score ?? 0
      const found = view
        .rows(table)
        .filter(row => live(row) && (one === undefined || row.id === one) && allowed(row))
        .filter(row => !hits || hits.has(table + '/' + row.id))
        .sort((a, b) => score(b) - score(a) || a.title.localeCompare(b.title, 'en') || (a.id < b.id ? -1 : 1))
      const data = []
      let size = 2
      for (const row of found.slice(start)) {
        const next = given(row, toldOf(view, row, {terms: [], allowed}), row.kind)
        size += JSON.stringify(next).length + 1
        if (data.length && size > limits.page) break
        data.push(next)
      }
      const omitted = Math.max(0, found.length - start - data.length)
      return {
        ok: true,
        data,
        omitted,
        cursor: omitted ? 'p1.' + (start + data.length) : null,
        evidence: {kind: 'digest', ref: table, sha: sha(data.map(found => found.source))}
      }
    }

  const reads = {
    'automations.list': list,
    'automations.read': readOne,
    'automations.check': check,
    'goals.list': listOf('goals'),
    'schedules.list': listOf('schedules')
  }
  const read = (view, request) =>
    Object.hasOwn(reads, request.action) ? reads[request.action](view, request) : no('unsupported')

  // ---------------------------------------------------------------- changes
  const inputOf = (view, made) => made.input ?? JSON.parse(view.text(made.textId).text)

  // IDs come from the operation and their order, so that a change made again gives the same rows.
  const newIds = operation => {
    let made = 0
    return what => {
      const hex = sha(operation + ':' + what + ':' + made++).slice(7)
      if (what === 'chat') return 'chat_' + hex.slice(0, 32)
      return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        '4' + hex.slice(13, 16),
        '8' + hex.slice(17, 20),
        hex.slice(20, 32)
      ].join('-')
    }
  }

  function draft(view, made, author) {
    const input = inputOf(view, made)
    const held = input.automation === undefined ? null : view.row('automations', input.automation)
    if (input.automation !== undefined) {
      if (!live(held) || held.account !== made.actor.account) return no('not_found', {at: 'automation'})
      if (input.base_revision !== held.revision) return no('stale_revision', {at: 'base_revision'})
    }
    const refused = undrawable(input.steps)
    if (refused) return no(refused.code, refused)
    const digest = patchDigest(input)
    const value = {
      kind: 'draft',
      id: 'draft_' + made.operation.slice(3),
      revision: 1,
      title: input.name,
      account: made.actor.account,
      workspace: made.workspace,
      author,
      draftedBy: null,
      withheld: held?.withheld ?? false,
      restrictedTo: 'none',
      draftOf: made.actor.kind === 'connection' ? made.actor.id : 'none',
      ownerOfChat: 'none',
      universe: writtenIn(view, made.run),
      status: 'known',
      operation: made.operation,
      digest: made.digest,
      body: {
        automation: held?.id ?? 'new',
        base: held?.revision ?? null,
        name: input.name,
        steps: input.steps,
        digest,
        patchDigest: digest,
        expires: clock.now() + limits.drafts.days * day
      }
    }
    return {
      ok: true,
      changes: [rowChange('drafts', value)],
      revision: null,
      evidence: {kind: 'digest', ref: value.body.automation, sha: digest},
      data: []
    }
  }

  // While DRAWN is off a schedule or a goal takes no drawn workflow. With it, that rule says which (Contract 5.18, 9).
  function drawnRefusal(view, action, input, account) {
    const named =
      action === 'workflows.activate'
        ? input.on && view.row('schedules', input.schedule)?.body.automation?.id
        : input.op !== 'create' && input.op !== 'edit'
          ? null
          : action === 'goals.change'
            ? input.automation
            : input.template?.action === 'automations.run' && input.template.input?.automation
    const row = named ? view.row('automations', named) : null
    if (!live(row) || row.account !== account || row.body.mode !== 'drawn') return null
    if (!drawn) return no('unsupported')
    const judged = drawn(view, {automation: row.id, revision: row.revision, digest: sha(row.body)})
    return judged.ok ? null : no(judged.code, {at: judged.at})
  }

  // What precheck and change both ask, so that a refusal at the start names the same code and place as one at the
  // effect. It writes nothing.
  function judge(
    view,
    {action, input: sent, requester, account, base, operation, hostOf = undefined, unproven = false, universe = 'none'}
  ) {
    const input = normalised(action, sent)
    return (
      drawnRefusal(view, action, input, account) ??
      command(view, {
        requester,
        account,
        action,
        input,
        base,
        at: clock.now(),
        newId: newIds(operation),
        offered,
        operation,
        hostOf,
        unproven,
        universe
      })
    )
  }

  function commit(view, made, author, hostOf) {
    const input = inputOf(view, made)
    const account = made.actor.account
    const answer = judge(view, {
      action: made.action,
      input,
      requester: {...made.actor, workspace: made.workspace, author},
      account,
      base: made.base,
      operation: made.operation,
      hostOf,
      unproven: made.unproven,
      universe: writtenIn(view, made.run)
    })
    if (!answer.ok) return no(answer.code, answer.at === undefined ? {} : {at: answer.at})
    // A mark alone leaves the revision, but the row still says which operation it was.
    const row = {...answer.row, operation: made.operation, digest: made.digest}
    const changes = [rowChange(tables[row.kind], row)]
    // Saved from a draft: the draft is done with.
    if (made.action === 'workflows.save' && input.draft) changes.push({table: 'drafts', id: input.draft, value: null})
    const marks = answer.marks && marksChange(view, {account, schedule: row.id, change: answer.marks})
    if (marks) changes.push(marks)
    return {
      ok: true,
      changes,
      revision: row.revision,
      evidence: {kind: 'revision', ref: row.id, sha: sha(row.body)},
      data: []
    }
  }

  const change = (view, {command: made, author, hostOf}) => {
    if (made.action === 'automations.draft') return draft(view, made, author)
    return commits.includes(made.action) ? commit(view, made, author, hostOf) : no('unsupported')
  }

  // ---------------------------------------------------------------- what stands
  // A row that carries the operation, else the row of edits that the engine's save wrote beside it.
  function standing(view, operation) {
    const carries = row => row.operation === operation
    const staged = view.rows('drafts').find(row => carries(row) && row.body.steps)
    if (staged)
      return {kind: 'draft', id: staged.id, revision: null, sha: staged.body.patchDigest, digest: staged.digest}
    for (const table of Object.values(tables)) {
      const row = view.rows(table).find(carries)
      if (row) return {kind: row.kind, id: row.id, revision: row.revision, sha: sha(row.body), digest: row.digest}
    }
    const edit = view.row('edits', operation)
    if (!Object.hasOwn(tables, edit?.kind ?? '') || edit.outcome !== 'applied') return null
    return {kind: edit.kind, id: edit.item, revision: edit.revision, sha: edit.sha, digest: edit.digest}
  }
  function readBack(view, {operation}) {
    const found = standing(view, operation)
    return found && {revision: found.revision, sha: found.sha}
  }
  function find(view, operation) {
    const found = standing(view, operation)
    if (!found) return null
    const {kind, id, revision, digest} = found
    return {target: {kind, id, revision}, revision, sha: found.sha, digest}
  }

  return Object.freeze({
    name: 'automations',
    kinds: Object.keys(tables),
    actions: [
      'automations.list',
      'automations.read',
      'automations.draft',
      'automations.check',
      'automations.run',
      'goals.list',
      'schedules.list',
      ...commits
    ],
    item,
    precheck,
    read,
    change,
    readBack,
    find,
    at
  })
}

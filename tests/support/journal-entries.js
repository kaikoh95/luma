// Whole, valid journal entries, receipts, connections and rows (Contracts J, Q, S and U). Each maker takes the
// fields to replace. The values are synthetic.
import {createHash} from 'node:crypto'

export const actorRef = {
  kind: 'connection',
  id: 'conn_a',
  account: 'acct-1',
  machine: 'm-1',
  grant: 2,
  origin: {connection: 'conn_a', grant: 2}
}
export const ownerRef = {
  kind: 'coordinator',
  id: 'm-0',
  account: 'acct-1',
  machine: 'm-0',
  grant: 'none',
  origin: 'none'
}
export const author = {kind: 'owner', id: 'acct-1', label: 'none'}
export const target = {kind: 'note', id: 'note-1', revision: 1}

export const head = (entry, x = {}) => ({
  epoch: 1,
  workspace: 'ws-1',
  account: 'acct-1',
  requester: actorRef,
  run: 'run_1',
  step: null,
  operation: 'op_1',
  ...entry,
  ...x
})

export const admission = x => ({
  via: 'local',
  connection: 'conn_a',
  grant: 2,
  epoch: 1,
  registry: 1,
  switches: null,
  standing: 'owner',
  constellation: 'c-1',
  review: false,
  at: 5,
  ...x
})

export const runOpened = x =>
  head(
    {
      type: 'run.opened',
      chat: 'chat_1',
      turn: 'turn_1',
      kind: 'command',
      parent: null,
      contract: 1,
      registry: 1,
      asked: [0],
      deadline: null,
      automation: null,
      draftedBy: null
    },
    x
  )

export const reserved = x =>
  head(
    {
      type: 'operation.reserved',
      action: 'notes.save',
      version: 1,
      target,
      digest: 'd1',
      input: 'text_in',
      chat: null,
      origin: 'connection',
      keySha: 'k',
      minted: false,
      separateFrom: null,
      deadline: null,
      base: null,
      commit: null,
      admission: admission()
    },
    x
  )

export const amounts = x => ({
  runs: 0,
  dispatches: 0,
  calls: 0,
  wallMs: 0,
  outputBytes: 0,
  money: null,
  raises: 0,
  asks: 0,
  drafts: 0,
  draftBytes: 0,
  addresses: 0,
  fetches: 0,
  webBytes: 0,
  localMs: 0,
  ...x
})

export const limitReserved = x =>
  head(
    {
      type: 'limit.reserved',
      actor: 'connection:conn_a',
      reservation: 'resv_1',
      parent: null,
      ...amounts({runs: 1, calls: 2, wallMs: 1000, outputBytes: 100, asks: 1})
    },
    x
  )

export const limitSettled = (x, used = null) =>
  head({type: 'limit.settled', reservation: 'resv_1', used, bound: used === null}, x)

export const stepOpened = (x, index = 0) =>
  head(
    {
      type: 'step.opened',
      index,
      action: 'notes.save',
      title: 'Save',
      required: true,
      machine: 'm-0',
      provider: null,
      inputRevision: null
    },
    {step: index, ...x}
  )

export const receipt = x => ({
  v: 1,
  id: 'rcpt_1',
  operation: 'op_1',
  action: 'notes.save',
  version: 1,
  target,
  digest: 'd1',
  run: 'run_1',
  step: 0,
  epoch: 1,
  executor: {kind: 'coordinator', machine: 'm-0'},
  attempt: 1,
  outcome: 'done',
  proof: 'read_back',
  revision: 2,
  evidence: {kind: 'revision', ref: 'note-1', sha: 's'},
  approver: null,
  requester: actorRef,
  at: 9,
  ...x
})

export const approver = x => ({
  kind: 'owner',
  id: 'acct-1',
  surface: 'app',
  proofClass: 'os-prompt',
  card: 'hand_1',
  digest: 'card-d',
  at: 8,
  ...x
})

export const intended = x =>
  head(
    {
      type: 'effect.intended',
      receiptId: 'rcpt_1',
      digest: 'd1',
      target,
      draft: null,
      executor: {kind: 'coordinator', machine: 'm-0'},
      deadline: 99,
      approver: null
    },
    {step: 0, ...x}
  )

export const settledEffect = x => head({type: 'effect.settled', receipt: receipt()}, {step: 0, ...x})

export const stateEntry = (of, from, to, x) =>
  head({type: 'state', of, from, to, reason: null}, {step: of === 'run' ? null : of, ...x})

export const route = x => ({
  connection: 'p-1',
  provider: 'synthetic',
  type: 'api',
  model: 'm',
  effort: null,
  host: 'm-0',
  revision: 1,
  ...x
})

export const usage = x => ({
  input: 5,
  cacheRead: 0,
  cacheWrite: 0,
  output: 3,
  reasoning: 0,
  source: 'provider',
  ...x
})

export const callIntended = x =>
  head(
    {
      type: 'call.intended',
      call: 'call_1',
      purpose: 'turn',
      route: route(),
      parts: {request: 12},
      transportBytes: 120,
      restrictedTo: 'none',
      caps: {calls: 1, outputBytes: 10, wallMs: 10},
      attempt: 1
    },
    {step: 0, ...x}
  )

export const callSettled = x =>
  head(
    {
      type: 'call.settled',
      call: 'call_1',
      outcome: 'answered',
      kept: false,
      usage: usage(),
      reply: 'text_reply',
      partial: false
    },
    {step: 0, ...x}
  )

export const raised = (x, body) =>
  head(
    {
      type: 'handoff.raised',
      handoff: 'hand_1',
      class: 'approval',
      reason: null,
      target,
      digest: 'card-d',
      card: 'text_card',
      pinned: [{kind: 'note', id: 'note-1', revision: 1, sha: 's'}],
      candidates: null,
      decline: 'dd',
      prompt: null,
      expires: 1000,
      control: 'press',
      private: false,
      answerers: 'owner',
      ...body
    },
    {step: 0, ...x}
  )

export const answered = (x, body) =>
  head(
    {
      type: 'handoff.answered',
      handoff: 'hand_1',
      decision: 'approve',
      digest: 'card-d',
      by: ownerRef,
      surface: 'app',
      proofClass: 'os-prompt',
      choice: null,
      text: null,
      ...body
    },
    {step: 0, ...x}
  )

export const connection = x => ({
  v: 1,
  id: 'conn_a',
  account: 'acct-1',
  confirmedBy: 'acct-1',
  constellation: 'c-1',
  door: 'local',
  device: 'none',
  label: 'mine',
  reportedName: 'agent',
  scopes: [
    {
      scope: 'status',
      targets: 'none',
      providers: 'none',
      universes: 'none',
      automations: 'none',
      actions: ['luma.status']
    }
  ],
  registryRevision: 1,
  grantRevision: 2,
  limits: {},
  switches: {
    version: 1,
    reasoning_start: 'press',
    task_and_workflow_start: 'press',
    device_action: 'press',
    own_note_save: 'press',
    web_address: 'press'
  },
  approved: {by: 'acct-1', at: 1, surface: 'app'},
  lastUse: null,
  base: 'active',
  holds: [],
  ...x
})

export const launch = x => ({
  v: 1,
  operation: 'op_launch',
  run: 'run_1',
  step: 0,
  machine: 'm-1',
  provider: 'synthetic',
  connection: 'p-1',
  action: 'tasks.run',
  version: 1,
  target: {kind: 'machine', id: 'm-1', revision: null},
  digest: 'd',
  requester: actorRef,
  actor: actorRef,
  workspace: 'ws-1',
  goal: 'text_goal',
  continuity: null,
  inputs: [{id: 'note-1', revision: 1, sha: 's', name: 'n', text: 'text_i'}],
  model: 'm',
  effort: null,
  mode: 'default',
  permission: 'ask',
  routeRevision: 1,
  budget: {calls: 1, wallMs: 10, outputBytes: 10, hold: 'soft'},
  epoch: 1,
  deadline: 99,
  lostContactMs: 35000,
  needsApprover: false,
  approver: null,
  bridge: 'none',
  resultTo: {chat: 'chat_1', turn: null},
  ...x
})

export const launchIntended = x =>
  head({type: 'launch.intended', launch: launch(), attempt: 1, label: null}, {step: 0, ...x})

export const item = (id, x) => ({
  kind: 'note',
  id,
  revision: 1,
  title: 'Synthetic',
  account: 'acct-1',
  workspace: 'ws-1',
  author,
  draftedBy: null,
  withheld: false,
  restrictedTo: 'none',
  draftOf: 'none',
  ownerOfChat: 'none',
  universe: 'none',
  status: 'known',
  operation: null,
  digest: null,
  body: {text: 'synthetic', diagrams: [], published: null},
  ...x
})

// Changes of a transaction, not rows alone.
export const noteRow = (id, x) => ({table: 'notes', id, value: item(id, x)})
export const textRow = (id, text, x) => ({
  table: 'texts',
  id,
  value: {
    id,
    author,
    text,
    bytes: Buffer.byteLength(text),
    sha: 'sha256:' + createHash('sha256').update(Buffer.from(text)).digest('hex'),
    ...x
  }
})

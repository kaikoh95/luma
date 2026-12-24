// The shapes of the engine that more than one file uses. Types only: nothing here runs or ships.
// A piece adds a shape when a second file needs it.

export type None = 'none'
export type Kind = 'coordinator' | 'web' | 'device' | 'schedule' | 'run' | 'connection'
export type State =
  'done' | 'running' | 'waiting' | 'reported' | 'blocked' | 'denied' | 'unavailable' | 'stopped' | 'failed' | 'unknown'
export type Proof = 'dispatched' | 'accepted_by_os' | 'confirmed_by_device' | 'read_back' | 'reported_by_provider'
export type HandoffClass = 'ambiguity' | 'question' | 'approval' | 'save' | 'start' | 'private-step' | 'provider-prompt'
export type Code =
  | 'not_connected'
  | 'luma_not_running'
  | 'signed_out'
  | 'paused'
  | 'ended'
  | 'restored'
  | 'scope_needed'
  | 'target_not_granted'
  | 'needs_person'
  | 'declined'
  | 'expired'
  | 'key_required'
  | 'key_reused'
  | 'key_expired'
  | 'possible_repeat'
  | 'stale_revision'
  | 'card_changed'
  | 'text_not_displayable'
  | 'ambiguous'
  | 'invalid_input'
  | 'coordinator_offline'
  | 'machine_offline'
  | 'busy'
  | 'limit_reached'
  | 'budget_reached'
  | 'unpriced_route'
  | 'model_signed_out'
  | 'files_refused'
  | 'answer_unreadable'
  | 'unsupported'
  | 'update_needed'
  | 'inside_a_run'
  | 'not_found'
  | 'unknown_outcome'
export type Who = 'agent' | 'owner' | 'luma' | 'nobody'
export type Retry = 'same-key' | 'new-key' | 'no'

// Contract Q
export interface Author {
  kind: 'owner' | 'member' | 'connection' | 'provider' | 'external' | 'luma'
  id: string
  label: string
}
export interface Origin {
  connection: string
  grant: number
}
export interface Requester {
  kind: Kind
  id: string
  account: {id: string; standing: 'owner' | 'member' | 'other' | 'guest'}
  constellation: string
  workspace: string
  machine: string
  grant: number | None
  origin: Origin | None
  author: Author
}
// The requester as the journal keeps it. It never holds a label.
export interface RequesterRef {
  kind: Kind
  id: string
  account: string
  machine: string
  grant: number | None
  origin: Origin | None
}

// Contract S
export interface Source {
  kind: string
  id: string
  revision: number | null
}
export interface Item {
  kind: string
  author: Author
  at: number
  value: any
  source: (Source & {sha: string}) | null
  restrictedTo: string[] | None
  partial: boolean
  omitted: number
  sources: Source[]
}
export interface ResultStep {
  index: number
  action: string
  title: string
  state: State
  proof: Proof | null
  receipt: string | null
  problem: Code | null
  required: boolean
}
export interface Result {
  v: 1
  state: State
  proof: Proof | null
  ids: {
    operation: string | null
    run: string | null
    chat: string | null
    receipt: string | null
    cursor: string | null
    omitted: number
  }
  steps: ResultStep[]
  waiting: {
    for: HandoffClass
    handoff: string
    target: {kind: string; id: string} | null
    expires: number
    link: string
  } | null
  problem: Code | null
  next: {who: Who; say: string; retry: Retry; ids: string[]} | null
  repeated: {at: number} | null
  error: boolean
  data: Item[]
}
export interface Receipt {
  v: number
  id: string
  operation: string
  action: string
  version: number
  target: {kind: string; id: string; revision: number | null}
  digest: string
  run: string
  step: number
  epoch: number
  executor: {kind: string; machine: string}
  attempt: number
  outcome: State
  proof: Proof | null
  revision: number | null
  evidence: {kind: 'revision' | 'digest' | 'observation' | 'report'; ref: any; sha: string | null} | null
  approver: {
    kind: Kind
    id: string
    surface: 'app' | 'portal'
    proofClass: 'os-prompt' | 'passport-session' | None
    card: string
    digest: string
    at: number
  } | null
  requester: RequesterRef
  at: number
}

// Contract J
export interface Entry {
  v: number
  seq: number
  at: number
  type: string
  epoch: number
  workspace: string
  account: string
  requester: RequesterRef
  run: string | null
  step: number | null
  operation: string | null
  [field: string]: any
}
export interface Change {
  table: string
  id: string
  value: any
}
export interface Store {
  open(): {entries: Entry[]; tables: Record<string, Map<string, any>>}
  append(record: {entries?: Entry[]; changes?: Change[]; flush?: boolean}): Promise<{seq: number}>
  close(): void
  copy(): Store
}

// Contract P
export interface Clock {
  now(): number
  sleep(ms: number, signal?: AbortSignal): Promise<void>
  every(ms: number, fn: () => unknown): () => unknown
  skew(offset: number): Clock
}

// @ts-check
// Contract H: what a card shows. Pure: it reads the view it is given and writes nothing.
import {contractVersion, personTitle, approvedForSite, siteOf} from './engine-contract.js'
import {canonical, patchDigest, sha} from './engine-identity.js'
import {noteName} from '../web/references.js'

// Control characters but line feed and tab, and every format, private-use, unassigned, lone surrogate and
// bidirectional character. The tag block is named because part of it is unassigned or format.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2028\u2029\u{e0000}-\u{e007f}]/u
// A markdown link or image: its label, then its address with one level of brackets, then an optional title.
const LINK = /!?\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?((?:[^\s()<>]|\([^\s()]*\))+)>?(?:\s+"([^"]*)")?\s*\)/g

// A link with no host, such as a script address, stays as it is written, so that the owner reads it whole.
// hides hears each whole address that the shown form leaves out.
const inert = (text, hides) =>
  text.replace(LINK, (written, label, address, title) => {
    const host = URL.canParse(address) ? new URL(address).host : ''
    if (!host) return written
    hides?.(address)
    return `${label}${title === undefined ? '' : ` "${title}"`} (${host})`
  })

// The table that holds the row of a target. A machine, a provider and an address have none.
const TABLES = {
  note: 'notes',
  draft: 'drafts',
  media: 'media',
  'universe-entry': 'universes',
  automation: 'automations',
  chat: 'chats',
  file: 'files'
}

const TARGET_FIELD = {'universe-entry': 'entry', run: 'operation'}

const refusal = {ok: false, code: 'text_not_displayable', at: null, entries: []}
const hidden = text => HIDDEN.test(text.normalize('NFC'))

// A stored title is never refused: each hidden character stands as its visible escape.
const escaped = text =>
  text.normalize('NFC').replace(new RegExp(HIDDEN, 'gu'), character => {
    const hex = character.codePointAt(0).toString(16).toUpperCase()
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`
  })

const nameOf = (view, {kind, id}) => {
  const held = TABLES[kind] ? view.row(TABLES[kind], id) : null
  if (!held) return null
  return {
    kind,
    author: held.author,
    at: 0,
    // A note is named by its first line where it has no title of its own.
    value: escaped(held.title ?? noteName(held.body.text)),
    source: {kind, id, revision: held.revision, sha: kind === 'draft' ? held.body.patchDigest : sha(held.body)},
    restrictedTo: held.restrictedTo,
    partial: false,
    omitted: 0,
    sources: []
  }
}

// An edge is named by its diagram and both ends, everything else by its title.
const choiceLabel = ({kind, value}) =>
  kind === 'edge'
    ? [value.diagram.title, value.from.label, value.label, value.to.label].filter(Boolean).join(' · ')
    : value.title

export function createCards({registry, limits}) {
  const displayed = (text, hides) =>
    hidden(text) ? {...refusal} : {ok: true, quote: inert(text.normalize('NFC'), hides)}
  function show(text) {
    return displayed(text)
  }

  function card(view, spec) {
    const {action, target, input, requester, launch, prompt, candidates, references, chat, limited, expires} = spec
    // Contract 6.8: the action that one press on this card can allow for the rest of the chat. The gate says it.
    const forChat = spec.forChat ?? null
    let refused = false
    const files = []
    const hiddenAddresses = new Set()
    // Every string that the card quotes passes here, so that each long one is a file the press waits for.
    const named = (string, name) => {
      if ([...string].length > limits.inline) {
        const bytes = Buffer.from(string)
        files.push({name: `${name}.txt`, bytes: bytes.length, sha: sha(bytes)})
      }
      return string
    }
    const quote = (text, name) => {
      const answer = displayed(text, address => hiddenAddresses.add(address))
      if (answer.ok) return named(answer.quote, name)
      refused = true
      return null
    }
    const quoted = (value, name) =>
      typeof value === 'string'
        ? quote(value, name)
        : Array.isArray(value)
          ? value.map((item, index) => quoted(item, `${name}.${index}`))
          : value && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, quoted(item, `${name}.${key}`)]))
            : value

    const row = action === null ? null : registry.action(action)
    const draft = row?.effect === 'draft'
    const body = prompt ? null : ['content', 'goal', 'text'].find(name => input?.[name] !== undefined)
    const address = input?.address ?? null
    if (address !== null && hidden(address)) refused = true
    const machine =
      launch?.machine ??
      (row?.family === 'devices_run' ? target.id : target.kind === 'tab' ? (input?.machine ?? null) : null)
    if (machine !== null && hidden(machine)) refused = true
    const route = {
      provider: launch?.provider ?? null,
      model: launch?.model ?? null,
      effort: launch?.effort ?? null,
      mode: launch?.mode ?? null
    }
    const text = prompt ? quote(prompt.text, 'text') : body ? quote(input[body], 'text') : null
    const patch = draft
      ? {
          digest: patchDigest(input),
          title: input.title === undefined ? null : quote(input.title, 'patch.title'),
          changes: quoted(input.changes ?? [], 'patch.changes')
        }
      : null

    // What the card already shows elsewhere is not repeated in fields. The chat is never shown.
    const elsewhere = (name, value) =>
      name === 'chat' ||
      name === body ||
      name === 'address' ||
      (draft && (name === 'title' || name === 'changes')) ||
      (name === 'machine' && value === machine) ||
      (Object.hasOwn(route, name) && value === route[name]) ||
      (name === 'references' &&
        value.every(item => references.some(held => held.kind === item.kind && held.id === item.id))) ||
      // The field that names the target, and no other one that happens to hold the same text.
      (name === (TARGET_FIELD[target.kind] ?? target.kind) && value === target.id)
    const fields = Object.keys(row?.input.properties ?? {})
      .filter(name => input?.[name] !== undefined && !elsewhere(name, input[name]))
      .map(name => {
        const value = input[name]
        if (typeof value === 'string') return {name, value: quote(value, `fields.${name}`)}
        const json = canonical(value)
        if (hidden(json)) refused = true
        return {name, value: named(json, `fields.${name}`)}
      })

    // A provider's choice ID goes back to it as it is, so it is checked and never rewritten.
    if (prompt?.choices.some(({id}) => hidden(id))) refused = true
    const offered = prompt?.choices.length
      ? prompt.choices.map(({id, label}) => ({id, label}))
      : // Stored titles and labels are never refused (Contract H), unlike what a provider offers.
        candidates.map(item => ({id: item.source.id, label: escaped(choiceLabel(item))}))
    const choices = offered.map(({id, label}) => ({id, label: quote(label, `choices.${id}`)}))

    const connection = requester.origin === 'none' ? null : view.connection(requester.origin.connection)
    // The agent's name is not part of the content, so it stands as written and hides no address.
    const reported = connection && !hidden(connection.reportedName) ? connection.reportedName.normalize('NFC') : null

    const addresses = [...new Set([...(address === null ? [] : [address]), ...hiddenAddresses])]
    addresses.forEach((held, index) => named(held, `addresses.${index}`))

    const shown = {
      patch,
      text,
      fields,
      files,
      addresses,
      references,
      machine,
      ...route,
      // The AI that the owner can say yes to, where that is what the request waits for.
      ...(spec.ai && {ai: spec.ai})
    }
    if (refused) return {...refusal}
    const face = {
      v: contractVersion,
      title: row ? row.title : personTitle,
      label: connection?.label ?? null,
      agent: reported,
      action,
      target: {kind: target.kind, id: target.id, name: nameOf(view, target)},
      reads: requester.origin === 'none' ? 'You' : 'You and the connected agent',
      ...shown,
      bytes: Buffer.byteLength(input ? canonical(input) : (prompt?.text ?? '')),
      choices,
      chatRevision: (chat === null ? null : view.chat(chat)?.revision) ?? 0,
      control:
        spec.class === 'save'
          ? 'save-discard'
          : spec.class === 'start' || spec.class === 'approval'
            ? 'press'
            : action === null
              ? 'answer'
              : choices.length
                ? 'choose'
                : 'press',
      // Only a note drafted out of something restricted has the field, so every other digest stays as it was.
      ...(limited ? {limited} : {}),
      // Only such a card has the field too.
      ...(forChat ? {forChat} : {}),
      // The site that Approve for this chat would cover, for the button's words.
      ...(forChat && approvedForSite(forChat) ? {site: siteOf(input?.address)} : {}),
      // And only the card of a connected program's call that a standing yes can cover.
      ...(spec.always ? {always: spec.always} : {})
    }
    return {ok: true, card: {...face, expires}, digest: sha(face), shown}
  }

  return {show, card}
}

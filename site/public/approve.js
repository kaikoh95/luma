'use strict'

// The owner reads here what is being approved and presses once. The portal holds
// only digests: the text comes with the link, and is drawn only when its digest
// is the one that was registered.
const kept = 'luma-approve'
const keptFor = 5 * 60 * 1000
const headings = new Map([
  ['grant', 'Approve this connection'],
  ['change', 'Approve this change'],
  ['resume', 'Resume this connection'],
  ['press', 'Approve this request']
])
// The page cannot know which of these a 404 is.
const unknown = 'This request is not open for this account. Start again in Luma.'

const byId = id => document.getElementById(id)
const main = byId('approve'),
  title = byId('title'),
  status = byId('status'),
  button = byId('action')
const request = byId('request'),
  compare = byId('compare')
const link = takeLink()
let binding, act, watching

// The fragment never goes to a server, and leaves the address at once. What was
// kept across a sign-in is taken away as soon as this page reads it.
function takeLink() {
  let link = location.hash.slice(1)
  if (link) history.replaceState(null, '', '/approve')
  try {
    const saved = sessionStorage.getItem(kept)
    sessionStorage.removeItem(kept)
    const {link: old, until} = JSON.parse(saved) || {}
    if (!link && until > Date.now() && until - Date.now() <= keptFor) link = old
  } catch {}
  return link
}

function say(message) {
  status.textContent = message
  main.removeAttribute('aria-busy')
}

function offer(label, action) {
  button.textContent = label
  button.disabled = false
  button.hidden = false
  act = action
}

// Nothing more can be done on this page.
function close(message) {
  watching?.disconnect()
  button.hidden = true
  say(message)
}

function forget() {
  request.hidden = compare.hidden = true
  byId('label').textContent = byId('code').textContent = ''
  byId('lines').replaceChildren()
}

function stale() {
  forget()
  title.textContent = 'Open a fresh link'
  close('Open the link from Luma again.')
}

function signInAgain(message) {
  watching?.disconnect()
  offer('Sign in again', () => {
    try {
      sessionStorage.setItem(kept, JSON.stringify({link, until: Date.now() + keptFor}))
    } catch {
      return say('This browser cannot keep the request across a sign-in. Allow site storage, then start again in Luma.')
    }
    // No sign-in can start on this page. The home page brings the owner back.
    location.assign('/#signin-workspace-approve')
  })
  say(message)
}

const post = body =>
  fetch('/api/tasks', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: {'Content-Type': 'application/json', 'X-Luma-Binding': binding},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000)
  })

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

// The text of the link where it is the registered one and has its stated form.
async function shownText(encoded, grant, challenge) {
  try {
    const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
    if (bytes.length > 8000 || (await digest(bytes)) !== grant.shown) return
    const text = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
    const string = value => typeof value === 'string'
    if (
      text.v === 1 &&
      text.kind === grant.kind &&
      headings.has(text.kind) &&
      text.code === challenge.slice(0, 8).toUpperCase() &&
      (text.label === null || string(text.label)) &&
      Array.isArray(text.lines) &&
      text.lines.every(line => string(line?.label) && string(line.text))
    )
      return text
  } catch {}
}

// Every value goes in as text, never as markup.
function draw(text) {
  title.textContent = headings.get(text.kind)
  byId('code').textContent = text.code
  byId('label').textContent = text.label || ''
  byId('lines').replaceChildren(
    ...text.lines.flatMap(line => {
      const term = document.createElement('dt'),
        value = document.createElement('dd')
      term.textContent = line.label
      value.textContent = line.text
      return [term, value]
    })
  )
  request.hidden = compare.hidden = false
}

async function claim(challenge, {kind, grant, connection, revision}) {
  button.disabled = true
  say('Approving…')
  let response
  try {
    response = await post({op: 'claimGrant', challenge, kind, grant, connection, revision})
  } catch {}
  if (response?.ok) return close('Approved. Return to Luma.')
  if (response?.status === 404) {
    forget()
    return close(unknown)
  }
  // A claim counts once, so a 409 also follows one that was accepted and whose answer was lost.
  if (response?.status === 409) {
    let entry
    try {
      const read = await post({op: 'readGrant', challenge})
      if (read.status === 404) {
        forget()
        return close(unknown)
      }
      if (read.ok) entry = await read.json()
    } catch {}
    if (entry)
      return close(
        entry.claimed ? 'Approved. Return to Luma.' : 'This request can no longer be approved. Start again in Luma.'
      )
  }
  if (response?.status === 401) return signInAgain('Sign in again to approve.')
  button.disabled = false
  say('Could not approve. Try again.')
}

async function load() {
  const [, challenge, encoded] = /^([a-f0-9]{64})\.([A-Za-z0-9_-]{1,10667})$/.exec(link || '') || []
  if (!challenge) return stale()
  button.hidden = true
  main.setAttribute('aria-busy', 'true')
  status.textContent = 'Checking this request…'
  try {
    const session = await fetch('/api/session', {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: {'X-Luma-Workspace': '1'},
      signal: AbortSignal.timeout(12000)
    })
    if (!session.ok) throw new Error()
    const account = await session.json()
    const signedOut = 'Sign in to the account that owns this computer to read the request.'
    if (!account.user) return signInAgain(signedOut)
    binding = account.binding
    const response = await post({op: 'readGrant', challenge})
    if (response.status === 404) return close(unknown)
    if (response.status === 401) return signInAgain(signedOut)
    if (!response.ok) throw new Error()
    const grant = await response.json()
    const text = await shownText(encoded, grant, challenge)
    if (!text) return stale()
    draw(text)
    if (grant.claimed) return close('Approved. Return to Luma.')
    if (!grant.fresh) return signInAgain('Sign in again to approve.')
    // The press counts only after the end of the text was in view.
    offer(headings.get(text.kind), () => claim(challenge, grant))
    button.disabled = true
    say('Read to the end, then approve.')
    watching = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      watching.disconnect()
      button.disabled = false
      say('')
    })
    watching.observe(byId('end'))
  } catch {
    offer('Try again', load)
    say('Could not check this request.')
  }
}

button.addEventListener('click', () => act())
// A new link in the same tab, or a return from the history, starts over.
window.addEventListener('hashchange', () => location.reload())
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
load()

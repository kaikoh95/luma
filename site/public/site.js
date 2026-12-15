'use strict'

const byId = id => document.getElementById(id)
const googleSlot = byId('google-signin')
const signout = byId('signout')
const unavailable = byId('unavailable')
const notice = byId('notice')
let busy = false

// All packages remain available without JavaScript, an account or a working API.
function recommend() {
  const ua = navigator.userAgent
  let platform
  if (/Android/i.test(ua)) platform = 'android'
  else if (/iPad|iPhone|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) platform = 'ios'
  else if (/Windows/i.test(ua)) platform = 'windows'
  else if (/Macintosh|Mac OS X/i.test(ua)) platform = 'macos'
  else if (/Linux/i.test(ua) && /arm64|aarch64/i.test(ua)) platform = 'linux-arm64'
  else if (/Linux/i.test(ua) && /x86_64|amd64/i.test(ua)) platform = 'linux-x64'
  const link = byId('recommended')
  if (!platform) {
    byId('all-platforms').hidden = true
    return
  }
  const file = byId(platform)
  link.href = file.href
  link.querySelector('span').textContent = platform === 'ios' ? 'Download iPhone source' :
    'Download for ' + file.querySelector('strong').textContent
  const requirements = {
    macos: 'Apple silicon · macOS 14 or later',
    windows: 'Windows x64 · Unsigned ZIP',
    android: 'Android 8 or later · Development APK',
    ios: 'iOS 17 or later · Requires Xcode on a Mac',
    'linux-x64': 'Linux x64 · Coordinator archive',
    'linux-arm64': 'Linux Arm64 · Coordinator archive'
  }
  byId('build-note').textContent = requirements[platform] + ' · Free'
}

function showError(message) {
  notice.querySelector('span').textContent = message
  notice.hidden = false
}

async function session(method = 'GET', credential) {
  const options = {
    method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(12000)
  }
  if (method === 'POST') {
    options.headers = { 'Content-Type': 'application/json' }
    options.body = JSON.stringify({ credential })
  }
  const response = await fetch('/api/session', options)
  if (!response.ok) throw new Error('Session unavailable')
  return response.json()
}

function showMember(user) {
  if (typeof user?.email !== 'string' || !user.email) throw new Error('Missing profile')
  byId('name').textContent = user.name?.trim() || user.email
  byId('email').textContent = user.email
  byId('public-home').hidden = true
  byId('member-home').hidden = false
  googleSlot.replaceChildren()
  signout.hidden = false
  unavailable.hidden = true
  notice.hidden = true
}

async function signIn(response) {
  if (busy || !signout.hidden) return
  busy = true
  try {
    if (typeof response?.credential !== 'string' || !response.credential) throw new Error('Missing credential')
    const { user } = await session('POST', response.credential)
    showMember(user)
  } catch {
    showError('Google sign-in could not be verified. Refresh to try again.')
  } finally {
    busy = false
  }
}

signout.addEventListener('click', async () => {
  if (busy) return
  busy = true
  signout.disabled = true
  try {
    const result = await session('DELETE')
    if (!result.ok) throw new Error('Sign-out failed')
    byId('name').textContent = ''
    byId('email').textContent = ''
    byId('member-home').hidden = true
    byId('public-home').hidden = false
    window.google?.accounts?.id?.disableAutoSelect?.()
    location.reload()
  } catch {
    showError('Couldn’t sign out. Check your connection and try again.')
    signout.disabled = false
    busy = false
  }
})

function loadGoogle() {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    const timeout = setTimeout(reject, 10000)
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.onload = () => { clearTimeout(timeout); resolve() }
    script.onerror = () => { clearTimeout(timeout); reject() }
    document.head.append(script)
  })
}

async function initialize() {
  try {
    const { user, clientId, nonce } = await session()
    if (user) return showMember(user)
    if (!clientId || !nonce) {
      unavailable.hidden = false
      return
    }
    await loadGoogle()
    const identity = window.google.accounts.id
    identity.initialize({
      client_id: clientId, nonce, callback: signIn, ux_mode: 'popup', auto_select: false
    })
    identity.renderButton(googleSlot, {
      type: 'standard', theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with',
      width: Math.min(210, Math.max(170, Math.floor(innerWidth * 0.9 - 112))), locale: 'en'
    })
  } catch {
    googleSlot.replaceChildren()
    unavailable.hidden = false
    showError('Sign-in is temporarily unavailable. You can still download and pair Luma.')
  }
}

function revealAnswer() {
  const entry = byId(location.hash.slice(1))
  if (entry?.matches('#faq details')) entry.open = true
}
window.addEventListener('hashchange', revealAnswer)
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
byId('retry').addEventListener('click', () => location.reload())
recommend()
revealAnswer()
initialize()

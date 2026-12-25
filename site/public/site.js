'use strict'

const byId = id => document.getElementById(id)
const home = byId('public-home')
const googleSlot = byId('google-signin')
const signout = byId('signout')
const menuSignout = byId('menu-signout')
const signoutButtons = [menuSignout,signout].filter(Boolean)
const unavailable = byId('unavailable')
const notice = byId('notice')
const signin = byId('signin')
const dialog = byId('auth-dialog')
const email = byId('auth-email')
const password = byId('auth-password')
const confirmation = byId('auth-confirm')
const register = byId('register-passkey')
const methodsPanel = byId('passport-settings')
const settings = byId('portal-settings')
let selectedUserEmail = ''
const account = byId('account')
const accountButton = byId('account-button')
const accountPanel = byId('account-panel')
const methodsVisible = () => !!methodsPanel && !settings.hidden && !methodsPanel.hidden
// What this browser keeps of the workspace is cleared and counted by the workspace's own file (Contract 5.11, 6).
// Nothing of it loads before the account menu opens.
const kept = () => import('/workspace-chats.js')
let unsent
// The sentence on edits that were not sent stands beside Sign out, and is asked each time the menu opens.
async function askUnsent() {
  try {
    unsent ??= kept().then(file => file.unsentNote(menuSignout, {scope: byId('menu-logout-scope')}))
    await (await unsent).ask()
  } catch {
    unsent = undefined
    console.error('unsent_notes_failed')
  }
}
// The copy of the notes and the chat outbox leave this browser, in 2 s at most. A failure never stops a sign-out.
async function clearKept() {
  const work = kept().then(file => file.clearDevice()).catch(() => console.error('clear_failed'))
  await Promise.race([work, new Promise(done => setTimeout(done, 2000))])
}
function showAccount(open) {
  if (accountButton.hidden || open === !accountPanel.hidden) return
  accountButton.setAttribute('aria-expanded', String(open))
  accountPanel.hidden = !open
  if (open) void askUnsent()
}
accountButton.addEventListener('click', () => showAccount(accountPanel.hidden))
document.addEventListener('keydown', event => {
  if (accountButton.hidden || dialog?.open || event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape' && !accountPanel.hidden) {
    event.preventDefault()
    showAccount(false)
    accountButton.focus({preventScroll:true})
  } else if (account.contains(event.target) && ['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault()
    showAccount(true)
    const items = [...accountPanel.querySelectorAll('a[href],button:enabled')].filter(item => item.getClientRects().length)
    const index = items.indexOf(document.activeElement)
    const next = event.key === 'ArrowDown' ? (index + 1) % items.length : Math.max(index,0) - 1
    items.at(next)?.focus()
  }
})
function dismissAccount(event) {
  if (!accountPanel.hidden && !account.contains(event.target)) showAccount(false)
}
document.addEventListener('pointerdown', dismissAccount, true)
document.addEventListener('click', dismissAccount, true)
document.addEventListener('focusin', dismissAccount)
function showSettings() {
  if (!settings) return
  if (location.hash === '#passport-settings') history.replaceState(null,'','/account')
  const enabled=location.pathname==='/account'
  settings.hidden=!enabled
  byId('luma-landing').hidden=enabled
  if (enabled && methodsVisible()) checkAccount()
  if (enabled) document.title='Account settings · Luma'
  else if (document.title==='Account settings · Luma') document.title='Luma Companion'
}
window.addEventListener('hashchange', showSettings)
window.addEventListener('popstate', showSettings)
byId('account-settings-link').addEventListener('click',event=>{
  if (!settings || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  showAccount(false)
  if(location.pathname!=='/account') history.pushState(null,'','/account')
  showSettings()
  const heading=settings.querySelector('h1')
  heading.tabIndex=-1
  heading.focus()
})
let methodsRead = 0
async function renderMethods(methods) {
  const read = ++methodsRead
  if (!methodsPanel) return
  const list = methodsPanel.querySelector('ul')
  if (methodsPanel.hidden) {
    list.replaceChildren()
    return
  }
  list.setAttribute('aria-busy', 'true')
  try {
    const {showMethods} = await import('/account-methods.js')
    if (read === methodsRead) showMethods(methodsPanel, methods)
  } catch {
    if (read !== methodsRead) return
    list.textContent = 'Reload to view sign-in methods.'
    list.setAttribute('aria-busy', 'false')
  }
}

let busy = false
let auth, authConfig, challenge, mode, switchToken, passportSession
let fresh = false
// A fixed local panel is the only sign-in return target. Never accept a
// redirect URL or concatenate a query string from a callback or storage.
const workspacePanels = new Map([
  ['install','install'],['chats','chats'],['desktops','remotes/desktops'],['browsers','remotes/desktops'],['beams','remotes/desktops'],
  ['goals','goals'],['schedules','schedules'],
  ['workflows','workflows'],['clips','clipboard'],['organizer','notes'],['machines','constellation'],
  ['accounts','constellation'],['activity','history'],['usage','usage'],['universes','universes'],['advanced','advanced'],['settings','settings'],['account','account'],['approve','approve']
])
const panel = value => workspacePanels.has(value) ? value : ''
const authHash = location.hash.startsWith('#signup-workspace') ? '#signup-workspace' : '#signin-workspace'
const requestedPanel = home && !location.search && location.hash.startsWith(authHash+'-') ?
  panel(location.hash.slice(authHash.length+1)) : ''
let workspaceLogin = !!home && !location.search && (location.hash === authHash || !!requestedPanel)
let workspacePanel = requestedPanel || ''
let openingWorkspace = false
// The panel approve leads to /approve, a page of its own, and wants a sign-in that has just happened.
const approving = () => workspaceLogin && workspacePanel === 'approve'
// That page keeps its link here while the owner signs in, five minutes at most.
try {
  const left = JSON.parse(sessionStorage.getItem('luma-approve'))?.until - Date.now()
  if (left > 0 && left <= 300000) setTimeout(() => sessionStorage.removeItem('luma-approve'), left)
  else sessionStorage.removeItem('luma-approve')
} catch {}
let challengeTime = 0

// A tab only announces that something changed. Never send identity, return
// targets or provider data between tabs. The portal cookie is authoritative.
let changes, initialized = false, checkPending = false, checkTimer, checkVersion = 0
try { changes = new BroadcastChannel('luma.workspace.sessions') } catch {}
function announceSession(signedOut = false) {
  checkVersion++
  checkPending = false
  clearTimeout(checkTimer)
  try { changes?.postMessage(signedOut ? {signedOut:true} : {sessionChanged:true}) } catch {}
}
function checkAccount() {
  const version = ++checkVersion
  if (methodsVisible()) renderMethods()
  checkPending = true
  clearTimeout(checkTimer)
  if (!initialized || document.hidden || busy || dialog?.open) return
  checkTimer = setTimeout(async () => {
    if (version !== checkVersion || document.hidden || busy || dialog?.open) return
    checkPending = false
    try {
      const {user,nonce,methods} = await session('GET', undefined, methodsVisible())
      if (version !== checkVersion || (user !== null && !user?.email)) return
      if (document.hidden || busy || dialog?.open) {
        checkPending = true
        return
      }
      // Drop the old page's in-memory provider client on an account change.
      if ((user?.email || '') !== selectedUserEmail) location.reload()
      else if (user && methodsVisible()) renderMethods(methods ?? null)
      else if (!user && authConfig && nonce !== challenge) {
        challenge = nonce
        challengeTime = Date.now()
      }
    } catch {
      if (version === checkVersion && methodsVisible()) renderMethods(null)
    }
  }, 120)
}
changes?.addEventListener('message', ({data}) => {
  if (!data?.sessionChanged && !data?.signedOut) return
  // If a form is open, let finishLogin confirm replacement before submitting.
  challengeTime = 0
  checkAccount()
})
function returned() {
  if (initialized && !document.hidden) checkAccount()
}
window.addEventListener('focus', returned)
document.addEventListener('visibilitychange', returned)

function desktopPlatform() {
  const ua = navigator.userAgent
  if (navigator.userAgentData?.mobile || /\bMobile\b/i.test(ua)) return ''
  if (/Windows NT/i.test(ua)) return 'windows'
  if (/Macintosh/i.test(ua) && navigator.maxTouchPoints < 2) return 'macos'
  if (/Linux/i.test(ua)) {
    if (/arm64|aarch64/i.test(ua)) return 'linux-arm64'
    if (/x86_64|amd64/i.test(ua)) return 'linux-x64'
  }
  return ''
}
function recommend() {
  const platform = desktopPlatform()
  const link = byId('recommended')
  if (!platform) {
    link.href = '/workspace'
    link.querySelector('span').textContent = 'Open web workspace'
    link.querySelector('use').setAttribute('href','#arrow')
    return
  }
  const card = byId(platform)
  link.href = card.getAttribute('href')
  link.querySelector('span').textContent = 'Download for ' + card.querySelector('strong').textContent
}

function showError(message) {
  notice.querySelector('span').textContent = message
  notice.hidden = false
}

async function session(method = 'GET', payload, methods = false) {
  const options = {
    method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(12000)
  }
  if (methods) options.headers = { 'X-Luma-Methods': '1' }
  if (method === 'POST') {
    options.headers = { 'Content-Type': 'application/json' }
    options.body = JSON.stringify(payload)
  }
  const checked = method === 'GET' && !methods
    ? await (await import('/passport-session.js')).readSession(options) : null
  const response = checked?.response ?? await fetch('/api/session', options)
  if (!response.ok) throw new Error('Session unavailable')
  const result = checked?.data ?? await response.json()
  if (method === 'POST' && result.user) announceSession()
  return result
}

function showMember(user, provider) {
  if (typeof user?.email !== 'string' || !user.email) throw new Error('Missing profile')
  if (workspaceLogin && (fresh || !approving())) {
    const slug=workspacePanels.get(workspacePanel)
    const target = approving() ? '/approve' : '/workspace'+(slug?'/'+slug:'')
    byId('signin-loading').querySelector('a').href = target
    location.replace(target)
    openingWorkspace = true
    if (dialog?.open && document.documentElement.hasAttribute('data-signing-in')) dialog.close()
    return
  }
  if (dialog?.open) dialog.close()
  signin.hidden = true
  const name = user.name?.trim() || ''
  if (home) {
    const first = name.split(/\s+/)[0]
    const greet = first.length > 0 && first.length <= 24 && !name.includes('@')
    byId('name').textContent = greet ? first : ''
    byId('greeting-name').hidden = !greet
    home.inert = true
    byId('member-home').hidden = false
    byId('open-app').hidden = !['macos','windows'].includes(desktopPlatform())
  }
  selectedUserEmail = user.email
  if (settings) {
    byId('account-name').textContent = name && name !== user.email ? name : 'Signed in as'
    byId('email').textContent = user.email
    const words = (name || user.email).split('@')[0].split(/\s+/).filter(Boolean)
    settings.querySelector('.account-avatar').textContent = [words[0],words.length > 1 && words.at(-1)]
      .filter(Boolean).map(word => Array.from(word)[0]).join('').toLocaleUpperCase()
    byId('settings-member').hidden = false
    byId('settings-guest').hidden = true
    methodsPanel.hidden = !authConfig?.passportClientId || provider !== 'supabase'
    byId('logout-scope').hidden = methodsPanel.hidden || !passportSession
    if (!byId('logout-scope').hidden) signout.setAttribute('aria-describedby','logout-scope')
    else signout.removeAttribute('aria-describedby')
  }
  byId('logout-notice').hidden = true
  googleSlot.replaceChildren()
  accountButton.hidden = false
  const showScope = !!(passportSession && provider === 'supabase')
  byId('menu-logout-scope').hidden = !showScope
  if (showScope) menuSignout.setAttribute('aria-describedby','menu-logout-scope')
  else menuSignout.removeAttribute('aria-describedby')
  for (const button of signoutButtons) button.hidden = false
  unavailable.hidden = true
  notice.hidden = true
  if (authConfig?.passkeys && auth) {
    const available = fresh && auth.canRegister()
    byId('passkey-settings').hidden = false
    register.hidden = !available
    byId('passkey-status').textContent = available ? '' : 'Sign out and sign in again on a supported browser to add a passkey.'
  }
  showSettings()
}

function clearMember() {
  showAccount(false)
  selectedUserEmail=''
  accountButton.hidden = true
  for (const button of signoutButtons) button.hidden = true
  if (settings) {
    byId('account-name').textContent = byId('email').textContent = settings.querySelector('.account-avatar').textContent = ''
    byId('settings-member').hidden = methodsPanel.hidden = true
    byId('settings-guest').hidden = false
    byId('passkey-settings').hidden = true
  }
  renderMethods()
  if (home) {
    byId('name').textContent = ''
    byId('member-home').hidden = true
    byId('open-app').hidden = true
    home.inert = false
  }
}

async function signIn(response) {
  if (busy || !accountButton.hidden) return
  busy = true
  try {
    if (typeof response?.credential !== 'string' || !response.credential) throw new Error('Missing credential')
    const { user } = await session('POST', {credential:response.credential})
    fresh = true
    showMember(user)
  } catch {
    showError('Google sign-in could not be verified. Refresh to try again.')
  } finally {
    busy = false
    if (checkPending) checkAccount()
  }
}

async function signOutLocally() {
  // A provider error must not prevent expiry of the local portal cookie.
  if (auth) try { await auth.signOut() } catch {}
  const result = await session('DELETE')
  if (!result.ok) throw new Error('Sign-out failed')
  announceSession(true)
  clearMember()
  window.google?.accounts?.id?.disableAutoSelect?.()
  return result
}

async function signOut({currentTarget}) {
  if (busy || accountButton.hidden) return
  busy = true
  showAccount(false)
  for (const button of signoutButtons) button.disabled = true
  document.body.inert = true
  try {
    const shared = await passportSession
    const complete = shared ? await shared.signOut(signOutLocally) : !(await signOutLocally()).passport
    await clearKept()
    // A hash-only navigation on the home page would leave this document inert.
    history.replaceState(null,'',complete?'/':'/#finish-sign-out')
    location.reload()
  } catch {
    document.body.inert = false
    showError('Couldn’t sign out. Check your connection and try again.')
    for (const button of signoutButtons) button.disabled = false
    ;(currentTarget===menuSignout?accountButton:currentTarget).focus({preventScroll:true})
    busy = false
    if (checkPending) checkAccount()
  }
}
for (const button of signoutButtons) button.addEventListener('click', signOut)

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

function errorText(error) {
  // The provider adapter supplies user-safe messages. Don't show transport or
  // module load failures, redirects, or any credential in the page.
  const text = error?.message
  if (typeof text !== 'string' || !text || text.length > 320 ||
      /https?:\/\/|[a-z0-9_-]{40}|access_token|refresh_token/i.test(text)) {
    return 'Something went wrong. Try again in a moment.'
  }
  return text
}

function authError(message = '') {
  const error = byId('auth-error')
  error.textContent = message
  error.hidden = !message
  if (message) error.scrollIntoView({block:'nearest'})
}

function visibility(visible) {
  password.type = visible ? 'text' : 'password'
  byId('show-password').classList.toggle('revealed', visible)
  byId('show-password').setAttribute('aria-label', visible ? 'Hide password' : 'Show password')
}

function changeView(next) {
  const passport = !!authConfig.passportClientId
  if (passport && (next === 'signup' || next === 'forgot')) next = 'login'
  if (next === 'signup' && (!authConfig.email || authConfig.signup === false)) next = 'login'
  if (['forgot','recovery'].includes(next) && (!authConfig.email || authConfig.recovery === false)) next = 'login'
  mode = next
  const login = mode === 'login'
  const signup = mode === 'signup'
  const forgot = mode === 'forgot'
  const recovery = mode === 'recovery'
  const switching = mode === 'switch'
  const fields = !passport && authConfig.email && (login || signup || forgot)
  const providers = (login || signup) && (authConfig.passportClientId || authConfig.google || (login && authConfig.passkeys))
  const [title, subtitle, submit] = {
    login: ['Sign in to Luma', passport
      ? 'Sign in or create an account on kaikoh.io. You’ll return to Luma.'
      : 'Open your web workspace.', 'Sign in'],
    signup: ['Create your account','Keep your chats and paired machines together.','Create account'],
    forgot: ['Reset your password','Enter your account email to get a reset link.','Send reset link'],
    recovery: ['Choose a new password','Use a password you don’t use elsewhere.','Save password and sign in'],
    confirm: ['Check your email','Open the confirmation link in this browser within 30 minutes to finish signing up.'],
    sent: ['Check your email','If this address matches an account, open the reset link in this browser within 30 minutes.'],
    switch: ['Continue signing in?','This will replace the Luma session in this browser.','Continue']
  }[mode]
  byId('auth-title').textContent = title
  byId('auth-subtitle').textContent = login && authConfig.signup === false
    ? 'Use an existing account. New registrations are closed.' : subtitle
  byId('auth-options').hidden = !providers
  byId('auth-passport').hidden = !providers || !authConfig.passportClientId
  byId('auth-google').hidden = !providers || !authConfig.google
  byId('auth-passkey').hidden = !login || !authConfig.passkeys
  byId('auth-divider').hidden = !(fields && providers)
  byId('auth-form').hidden = !(fields || recovery || switching)
  byId('auth-submit').textContent = submit || ''
  byId('email-field').hidden = email.disabled = !fields
  byId('password-field').hidden = password.disabled = !(recovery || signup || (login && fields))
  byId('confirm-field').hidden = confirmation.disabled = !recovery
  byId('password-label').textContent = recovery ? 'New password' : 'Password'
  byId('forgot-password').hidden = !login || !fields || authConfig.recovery === false
  byId('password-hint').hidden = !(signup || recovery)
  password.autocomplete = signup || recovery ? 'new-password' : 'current-password'
  password.minLength = signup || recovery ? 8 : 1
  if (signup || recovery) password.setAttribute('aria-describedby','password-hint')
  else password.removeAttribute('aria-describedby')
  password.value = confirmation.value = ''
  visibility(false)
  byId('auth-switch').hidden = passport || !authConfig.email || recovery || switching || (login && authConfig.signup === false)
  byId('auth-switch').querySelector('span').textContent = login ? 'New to Luma?' : signup ? 'Already registered?' : ''
  byId('change-auth').textContent = login ? 'Create an account' : signup ? 'Sign in' : 'Back to sign in'
  authError()
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  byId('auth-title').focus({preventScroll:true})
}

// location.assign returns before the new document loads. Keep the button
// busy through that gap, but let the user retry if navigation was stopped.
function waitForNavigation() {
  return new Promise((resolve, reject) => {
    function leaving() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      window.removeEventListener('pagehide', leaving)
      reject(new Error('Sign-in didn’t open. Please try again.'))
    }, 15000)
    window.addEventListener('pagehide', leaving, {once:true})
  })
}

async function attempt(label, action, redirectButton) {
  if (busy || !dialog.open) return
  busy = true
  if (redirectButton) {
    redirectButton.setAttribute('aria-busy','true')
    redirectButton.setAttribute('aria-description',label)
  } else {
    authError()
    dialog.setAttribute('aria-busy','true')
    byId('auth-progress').textContent = label
  }
  const controls = dialog.querySelectorAll('button:not(:disabled),input:not(:disabled)')
  for (const el of controls) el.disabled = true
  const screen = mode
  try {
    await action()
    if (redirectButton) await waitForNavigation()
  } catch (error) {
    authError(errorText(error))
  } finally {
    for (const el of controls) {
      if (el.tagName === 'BUTTON' || mode === screen) el.disabled = false
    }
    if (redirectButton) {
      redirectButton.removeAttribute('aria-busy')
      redirectButton.removeAttribute('aria-description')
    } else {
      byId('auth-progress').textContent = ''
      dialog.removeAttribute('aria-busy')
    }
    busy = false
  }
}

async function finishLogin(accessToken, passportRefresh) {
  if (!accessToken) throw new Error('No sign-in response. Please try again.')
  let result, clearedAccount = false
  try {
    if (challenge && (checkPending || Date.now() - challengeTime > 9 * 60000)) {
      const current = await session()
      challenge = current.nonce
      challengeTime = Date.now()
      if (current.user) {
        // Another tab signed in while this page was idle.
        switchToken = {accessToken, passportRefresh}
        return changeView('switch')
      }
    }
    if (!challenge && (mode === 'switch' || mode === 'recovery' || approving())) {
      // A callback may arrive in an already signed-in tab. Only replace that
      // session after an explicit confirmation or password form submission.
      const cleared = await (await import('/passport-session.js')).sequence(() => session('DELETE'))
      if (!cleared.ok) throw new Error()
      clearedAccount = true
      clearMember()
      signin.hidden = false
      challenge = (await session()).nonce
      challengeTime = Date.now()
    }
    if (!challenge) throw new Error()
    result = await session('POST', {accessToken, nonce:challenge, ...(passportRefresh ? {passportRefresh} : {})})
  } catch {
    // Never announce the transient signed-out state during a successful switch.
    if (clearedAccount) announceSession(true)
    throw new Error('Couldn’t verify your sign-in. Refresh the page and try again.')
  }
  challenge = switchToken = undefined
  fresh = true
  showMember(result.user, result.provider)
  if (openingWorkspace || methodsVisible()) return
  byId('member-title').tabIndex = -1
  byId('member-title').focus({preventScroll:true})
  if (document.activeElement === byId('member-title')) byId('member-title').toggleAttribute('data-quiet-focus', true)
}

function bindLogin() {
  // Keep the caret and active border on direct entry. A keyboard or assistive
  // focus gets the usual ring, including when returning from the welcome title.
  dialog.addEventListener('pointerdown', ({target}) => {
    const field = target.closest('label')?.control || target
    if (!field.matches('#auth-form input')) return
    field.toggleAttribute('data-quiet-focus', true)
    requestAnimationFrame(() => {
      if (document.activeElement !== field) field.removeAttribute('data-quiet-focus')
    })
  }, true)
  dialog.addEventListener('click', ({detail, target}) => {
    if (detail && target === document.activeElement && target.matches('#auth-form input')) target.toggleAttribute('data-quiet-focus', true)
  })
  document.addEventListener('focusout', ({target}) => target.removeAttribute('data-quiet-focus'), true)

  signin.addEventListener('click', () => {
    if (location.pathname !== '/') return location.assign('/#signin')
    if(!location.hash && !location.search){
      workspaceLogin=true
      history.replaceState(null,'','/#signin-workspace')
    }
    changeView('login')
  })
  byId('auth-close').addEventListener('click', () => dialog.close())
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  dialog.addEventListener('close', () => {
    if (!openingWorkspace) document.documentElement.removeAttribute('data-signing-in')
    if (!openingWorkspace && workspaceLogin && accountButton.hidden) {
      workspaceLogin = false
      if (location.hash === authHash+(workspacePanel?'-'+workspacePanel:'') || location.hash === '#signin-workspace') history.replaceState(null,'','/')
      workspacePanel = ''
    }
    email.value = password.value = confirmation.value = ''
    switchToken = undefined
    visibility(false)
    if (checkPending) checkAccount()
  })
  byId('show-password').addEventListener('click', () => visibility(password.type === 'password'))
  byId('change-auth').addEventListener('click', () => changeView(mode === 'login' ? 'signup' : 'login'))
  byId('forgot-password').addEventListener('click', () => changeView('forgot'))
  byId('auth-passport').addEventListener('click', event => attempt('Opening kaikoh.io…', async () => {
    const shared = await passportSession
    return shared ? shared.sequence(() => auth.passport()) : auth.passport()
  }, event.currentTarget))
  byId('auth-google').addEventListener('click', () => attempt('Opening Google…', () => auth.google()))
  byId('auth-passkey').addEventListener('click', () => attempt('Waiting for your passkey…', async () => {
    await finishLogin((await auth.passkeySignIn()).accessToken)
  }))

  byId('auth-form').addEventListener('submit', event => {
    event.preventDefault()
    if (mode === 'recovery' && password.value !== confirmation.value) {
      authError('The passwords don’t match. Check both entries.')
      confirmation.focus()
      return
    }
    const address = email.value.trim()
    const secret = password.value
    const label = {forgot:'Sending reset link…', signup:'Creating account…', recovery:'Updating password…'}
    attempt(label[mode] || 'Signing in…', async () => {
      if (mode === 'switch') return finishLogin(switchToken?.accessToken, switchToken?.passportRefresh)
      if (mode === 'forgot') {
        await auth.forgot(address)
        return changeView('sent')
      }
      if (mode === 'signup') {
        const result = await auth.signUp(address, secret)
        if (result.pending) return changeView('confirm')
        return finishLogin(result.accessToken)
      }
      if (mode === 'recovery') return finishLogin((await auth.setPassword(secret)).accessToken)
      if (mode === 'login') return finishLogin((await auth.emailSignIn(address, secret)).accessToken)
    })
  })

  register.addEventListener('click', async () => {
    if (busy || !auth || !fresh) return
    const status = byId('passkey-status')
    status.removeAttribute('data-error')
    if (!auth.canRegister()) {
      register.hidden = true
      status.textContent = 'Sign out and sign in again to add a passkey.'
      return
    }
    busy = register.disabled = true
    for (const button of signoutButtons) button.disabled = true
    status.textContent = 'Follow the prompt on your device.'
    try {
      await auth.registerPasskey()
      status.textContent = 'Passkey added. You can use it next time you sign in.'
      register.hidden = true
    } catch (error) {
      status.setAttribute('data-error','')
      status.textContent = errorText(error)
    } finally {
      busy = register.disabled = false
      for (const button of signoutButtons) button.disabled = false
      if (checkPending) checkAccount()
    }
  })
}

async function configureAccount({user, provider, nonce, supabase}) {
  // Keep email enabled for outstanding reset callbacks. New sign-ins and
  // passkey registration belong to the shared account when configured.
  authConfig = supabase.passportClientId ? {...supabase,google:false,passkeys:false} : supabase
  challenge = nonce
  challengeTime = Date.now()
  const faq = byId('google-questions')
  faq.querySelector('summary').textContent = 'Do I need to sign in?'
  faq.querySelector('p').textContent = 'You can download and pair on a private network without signing in. Sign in to register a coordinator for Luma sync or use the web workspace. Link your Constellation to your account once. Sign in with that account to see your authorized machines on another browser. For a protected link, also select your saved browser key file. Install and pair the app on each machine that will perform work.'
  const privacy = byId('privacy').querySelector('p')
  privacy.textContent = privacy.textContent.replace('Google account identifier', 'account identifier from Supabase')
  if (authConfig.passportClientId) byId('auth-passport').querySelector('span').textContent = 'Continue with kaikoh.io'
  if (!authConfig.passportClientId && !authConfig.google && !authConfig.email && !authConfig.passkeys) {
    if (user) showMember(user, provider)
    else unavailable.hidden = false
    return
  }
  try {
    const { createAuth } = await import('/auth-client.js')
    auth = createAuth(authConfig, () => workspaceLogin ? workspacePanel || 'chat' : null)
  } catch {
    if (!user) throw new Error()
    showMember(user, provider)
    showError('Extra sign-in options could not load. You’re still signed in.')
    return
  }
  if (user) showMember(user, provider)
  let result
  try {
    result = await auth.callback()
    if (result?.recovery) {
      if (!authConfig.email || authConfig.recovery === false) throw new Error('Password changes are unavailable.')
      if (!user) signin.hidden = false
      return changeView('recovery')
    }
    if (result?.accessToken) {
      workspaceLogin = result.workspace === true
      workspacePanel = workspaceLogin ? panel(result.panel) : ''
      if (!user) return await finishLogin(result.accessToken, result.passportRefresh)
      switchToken = {accessToken:result.accessToken, passportRefresh:result.passportRefresh}
      return changeView('switch')
    }
  } catch (error) {
    if (user) showError(errorText(error))
    else {
      signin.hidden = false
      changeView('login')
      authError(errorText(error))
    }
    return
  }
  if (user) {
    if (approving()) changeView('login')
    return
  }
  signin.hidden = false
  if (workspaceLogin) changeView(authHash === '#signup-workspace' ? 'signup' : 'login')
  else if (location.hash === '#signup') changeView('signup')
  else if (location.hash === '#signin') changeView('login')
}

async function initialize() {
  try {
    const result = await session()
    const { user, clientId, nonce, supabase } = result
    if (supabase?.passportClientId && (home || user) && location.origin === 'https://luma.kaikoh.io')
      passportSession = import('/passport-session.js').catch(() => null)
    // Secondary pages only read the portal session. Provider callbacks,
    // registration and sign-in redirects are handled on the home page.
    if (!home || location.pathname === '/account') {
      authConfig = supabase
      if (user) showMember(user, result.provider)
      else if (supabase || clientId) signin.hidden = false
      else unavailable.hidden = false
      return
    }
    if (!location.search && location.hash === '#finish-sign-out') {
      history.replaceState(null,'','/')
      if (!user && result.supabase?.passportClientId && location.origin === 'https://luma.kaikoh.io')
        byId('logout-notice').hidden = false
    }
    if (result.supabase) return await configureAccount(result)
    if (user) {
      showMember(user)
      if (!approving()) return
      // Direct Google sign-in has no dialog for a session that stands. It is kept until the owner signs out.
      showError('Sign out, sign in again, then open the link from Luma once more.')
      byId('retry').hidden = true
      document.documentElement.removeAttribute('data-signing-in')
      document.documentElement.removeAttribute('data-account-loading')
      showAccount(true)
      menuSignout.focus()
      return
    }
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
    unavailable.hidden = !accountButton.hidden
    showError(home ? 'Sign-in is temporarily unavailable. You can still download and pair Luma.' : 'Could not check your account.')
  }
}

// The header slides away on the way down and returns on the way up. It stays for the keyboard and for a jump in the page.
function followScroll() {
  const header = document.querySelector('body>header')
  const root = document.documentElement
  let anchor = Math.max(0, scrollY)
  let jumping = !!location.hash
  let frame = 0
  const measure = () => {
    frame = 0
    // Clamp the bounce at both ends of the page, and ignore tiny reversals.
    const y = Math.max(0, Math.min(scrollY, root.scrollHeight - innerHeight))
    header.classList.toggle('raised', y > 0)
    if (jumping || y < 80 || y < anchor - 6) {
      header.classList.remove('tucked')
      anchor = y
    } else if (y > anchor + 14) {
      header.classList.add('tucked')
      anchor = y
    }
  }
  const show = () => {
    jumping = true
    header.classList.remove('tucked')
  }
  const resume = () => { jumping = false }
  window.addEventListener('scroll', () => { frame ||= requestAnimationFrame(measure) }, {passive:true})
  window.addEventListener('wheel', resume, {passive:true})
  window.addEventListener('pointerdown', resume, {passive:true})
  window.addEventListener('keydown', event => event.key === 'Tab' ? show() : resume())
  window.addEventListener('hashchange', show)
  header.addEventListener('focusin', show)
  document.addEventListener('click', event => { if (event.target.closest?.('a[href]')?.hash) show() })
  measure()
}
function revealAnswer() {
  const entry = byId(location.hash.slice(1))
  if (entry?.matches('#faq details')) entry.open = true
}
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
byId('retry').addEventListener('click', () => location.reload())
function offerSetupPrompt(helper){
  const copy=helper.querySelector('button'),prompt=helper.querySelector('pre'),status=helper.querySelector('[role=status]')
  if(!copy || !prompt?.textContent.trim()) return
  copy.hidden=false
  copy.addEventListener('click',async()=>{
    try{
      await navigator.clipboard.writeText(prompt.textContent.trim())
      status.textContent=helper.closest('.phone-guide')?'Prompt copied. Paste it on the connected computer.':
        'Prompt copied. Paste it into your assistant on the new device.'
    }catch{
      helper.querySelector('details').open=true
      prompt.focus()
      const selection=window.getSelection(),range=document.createRange()
      range.selectNodeContents(prompt)
      selection.removeAllRanges()
      selection.addRange(range)
      status.textContent='Select Copy to copy the highlighted prompt.'
    }
  })
}
if (home) {
  bindLogin()
  document.querySelectorAll('.setup-helper').forEach(offerSetupPrompt)
  // A second click on the same fragment scrolls again without firing hashchange.
  for(const link of document.querySelectorAll('a[href^="#install-"]')){
    link.addEventListener('click',event=>{
      if(location.hash===link.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) revealAnswer()
    })
  }
  recommend()
  revealAnswer()
  window.addEventListener('hashchange', revealAnswer)
} else {
  signin.addEventListener('click', () => location.assign('/#signin'))
}
followScroll()
account.setAttribute('aria-busy','true')
initialize().finally(() => {
  // replace() returns while this document is still visible. Hold the same
  // sleeping mascot until the workspace takes over and plays its wake.
  if (!openingWorkspace && !(workspaceLogin && dialog?.open))
    document.documentElement.removeAttribute('data-signing-in')
  document.documentElement.removeAttribute('data-account-loading')
  account.removeAttribute('aria-busy')
  initialized = true
  if (checkPending) checkAccount()
})

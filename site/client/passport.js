const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const lifetime = 10 * 60 * 1000
const encode = bytes => btoa(String.fromCharCode(...bytes))
  .replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '')
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))

export function createPassport({url,passportClientId},home,returnPanel) {
  const enabled = typeof passportClientId === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(passportClientId)
  const key = 'luma.passport.' + new URL(url).hostname
  const client = {client_id:passportClientId,redirect_uri:home}

  function clear() {
    try { sessionStorage.removeItem(key) } catch {}
  }

  // A returned code must belong to the client, tab and sign-in attempt that requested it.
  function pending() {
    try {
      const raw = sessionStorage.getItem(key)
      if (!raw) return null
      const item = JSON.parse(raw)
      const remaining = item.expires - Date.now()
      if (enabled && item.clientId === passportClientId && tokenPattern.test(item.state) &&
          tokenPattern.test(item.verifier) && Number.isSafeInteger(item.expires) &&
          remaining > 0 && remaining <= lifetime) {
        setTimeout(() => {
          try { if (sessionStorage.getItem(key) === raw) clear() } catch {}
        }, remaining)
        return item
      }
    } catch {}
    clear()
    return null
  }

  async function start() {
    if (!enabled) throw new Error()
    const state = random(), verifier = random()
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    const target = new URL('/auth/v1/oauth/authorize',url)
    target.search = new URLSearchParams({
      ...client,response_type:'code',scope:'openid email profile',state,
      code_challenge:encode(new Uint8Array(digest)),code_challenge_method:'S256'
    })
    sessionStorage.setItem(key,JSON.stringify({
      clientId:passportClientId,state,verifier,expires:Date.now()+lifetime,panel:returnPanel()
    }))
    if (!pending()) throw new Error()
    location.assign(target.href)
  }

  async function exchange(query,saved) {
    clear()
    const code = query.get('code')
    if (!saved || query.size !== 2 || query.get('state') !== saved.state ||
        !code || !/^[A-Za-z0-9._~-]{1,1024}$/.test(code)) throw new Error()
    const response = await fetch(url+'/auth/v1/oauth/token',{
      method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({...client,grant_type:'authorization_code',code,code_verifier:saved.verifier})
    })
    if (!response.ok || response.redirected) throw new Error()
    const {access_token,refresh_token} = await response.json()
    if (typeof access_token !== 'string' || !access_token ||
        typeof refresh_token !== 'string' || !refresh_token) throw new Error()
    return {access_token,refresh_token}
  }

  return {enabled,clear,pending,start,exchange}
}

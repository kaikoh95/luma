// @ts-check
// The unlock of a locked Mac from a paired browser. The password is sealed here for a key that the Mac made for this
// one attempt, so the coordinator and the relay carry only what they cannot open. Nothing stores it.
const encoder = new TextEncoder()
const curve = {name: 'ECDH', namedCurve: 'P-256'}
const text = (/** @type {ArrayBuffer | Uint8Array} */ bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const binary = (/** @type {string} */ value) => Uint8Array.from(atob(value), sign => sign.charCodeAt(0))

/**
 * mac/Action/Unlock.swift opens this. A test hands in the pair and the iv; nothing else does.
 * @param {string} password
 * @param {{id: string, device: string, key: string}} attempt key is the public key of the Mac, in base64
 * @param {{pair?: CryptoKeyPair, iv?: Uint8Array<ArrayBuffer>}} [fixed]
 */
export async function sealPassword(
  password,
  {id, device, key},
  {pair, iv = crypto.getRandomValues(new Uint8Array(12))} = {}
) {
  const own = pair ?? (await crypto.subtle.generateKey(curve, false, ['deriveBits']))
  const mine = text(await crypto.subtle.exportKey('raw', own.publicKey))
  const theirs = await crypto.subtle.importKey('raw', binary(key), curve, false, [])
  const shared = await crypto.subtle.deriveBits({name: 'ECDH', public: theirs}, own.privateKey, 256)
  const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  // The attempt, the device and both public keys: a box fits no other attempt.
  const info = encoder.encode(['luma.unlock.v1', id, device, key, mine].join('\n'))
  const aes = await crypto.subtle.deriveKey(
    {name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info},
    base,
    {name: 'AES-GCM', length: 256},
    false,
    ['encrypt']
  )
  const bytes = encoder.encode(password)
  try {
    return {key: mine, iv: text(iv), box: text(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, aes, bytes))}
  } finally {
    bytes.fill(0)
  }
}

/**
 * The form in place of the picture. submit answers with the words to show. The field is empty before the password
 * goes anywhere, and there is no form element, so that no browser offers to keep it.
 * @param {any} document
 * @param {{submit: (password: string) => Promise<string>, cancel: () => void, words?: string, action?: string}} doors
 */
export function unlockForm(
  document,
  {submit, cancel, action = 'Unlock', words = 'This Mac is locked. Type its password to unlock it.'}
) {
  const make = (/** @type {string} */ tag, words = '', className = '') => {
    const node = document.createElement(tag)
    node.textContent = words
    node.className = className
    return node
  }
  const box = make('div', '', 'screen-unlock')
  const label = make('label', '', 'field')
  const field = document.createElement('input')
  field.type = 'password'
  field.autocomplete = 'off'
  field.maxLength = 256
  label.append(make('span', 'Mac password'), field)
  const actions = make('div')
  const go = make('button', action, 'btn primary')
  const no = make('button', 'Cancel', 'btn')
  go.type = no.type = 'button'
  actions.append(go, no)
  const said = make('p')
  said.setAttribute('role', 'status')
  async function send() {
    if (go.disabled) return
    const password = field.value
    field.value = ''
    if (!password) return
    go.disabled = field.disabled = true
    said.textContent = 'Checking…'
    said.textContent = await submit(password)
    go.disabled = field.disabled = false
  }
  go.onclick = () => send()
  field.onkeydown = (/** @type {any} */ event) => {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    void send()
  }
  no.onclick = () => {
    field.value = ''
    cancel()
  }
  box.append(make('p', words), label, actions, said)
  return box
}

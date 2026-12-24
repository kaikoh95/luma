// Contract 4F, CRYPTO: sealed boxes, envelopes and recovery keys of a workspace. WebCrypto alone, so that the
// browser and Node share this file. It imports nothing.
const encoder = new TextEncoder()
const curve = {name: 'ECDH', namedCurve: 'P-256'}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item) ?? 'null').join(',') + ']'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  return (
    '{' +
    Object.keys(value)
      .sort()
      .filter(name => value[name] !== undefined)
      .map(name => JSON.stringify(name) + ':' + canonical(value[name]))
      .join(',') +
    '}'
  )
}

const toText = bytes => {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
const fromText = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
const refused = () => Error('box_refused')

export async function raw(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

export const newKey = async () => crypto.getRandomValues(new Uint8Array(32))

const aesKey = (key, use) => crypto.subtle.importKey('raw', key, 'AES-GCM', false, [use])

async function box(key, bytes, additionalData) {
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({name: 'AES-GCM', iv: nonce, ...additionalData}, key, bytes)
  )
  const out = new Uint8Array(12 + sealed.length)
  out.set(nonce)
  out.set(sealed, 12)
  return out
}
async function unbox(key, bytes, additionalData) {
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {name: 'AES-GCM', iv: bytes.subarray(0, 12), ...additionalData},
      key,
      bytes.subarray(12)
    )
  )
}

const bound = place => ({additionalData: encoder.encode(canonical(['luma.workspace.v1', ...place]))})
export async function seal(key, place, bytes) {
  return box(await aesKey(key, 'encrypt'), bytes, bound(place))
}
export async function open(key, place, bytes) {
  try {
    return await unbox(await aesKey(key, 'decrypt'), bytes, bound(place))
  } catch {
    throw refused()
  }
}

const publicText = async key => toText(new Uint8Array(await crypto.subtle.exportKey('raw', key)))

export async function deviceKeys({extractable = false} = {}) {
  const pair = await crypto.subtle.generateKey(curve, extractable, ['deriveBits'])
  return {publicKey: await publicText(pair.publicKey), privateKey: pair.privateKey}
}

// The key that seals one envelope: ECDH, then HKDF-SHA256 bound to the envelope's place.
async function envelopeKey(privateKey, publicKey, place, use) {
  const other = await crypto.subtle.importKey('raw', fromText(publicKey), curve, false, [])
  const shared = await crypto.subtle.deriveBits({name: 'ECDH', public: other}, privateKey, 256)
  const input = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(place)},
    input,
    {name: 'AES-GCM', length: 256},
    false,
    [use]
  )
}
const envelopePlace = (workspace, recipient, keyVersion) =>
  canonical(['luma.envelope.v1', workspace, recipient, keyVersion])

export async function wrap({key, keyVersion, workspace, recipient}) {
  const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits'])
  const sealing = await envelopeKey(
    pair.privateKey,
    recipient,
    envelopePlace(workspace, recipient, keyVersion),
    'encrypt'
  )
  return {recipient, keyVersion, ephemeral: await publicText(pair.publicKey), box: toText(await box(sealing, key))}
}

export async function unwrap({envelope, workspace, publicKey, privateKey}) {
  try {
    if (envelope.recipient !== publicKey) throw refused()
    const own = ArrayBuffer.isView(privateKey)
      ? await crypto.subtle.importKey('pkcs8', privateKey, curve, false, ['deriveBits'])
      : privateKey
    const place = envelopePlace(workspace, publicKey, envelope.keyVersion)
    return await unbox(await envelopeKey(own, envelope.ephemeral, place, 'decrypt'), fromText(envelope.box))
  } catch {
    throw refused()
  }
}

export async function recoveryKeys() {
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits'])
  const {d} = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return {publicKey: await publicText(pair.publicKey), secret: d}
}

export async function recoveryKey({publicKey, secret}) {
  try {
    const point = fromText(publicKey)
    return await crypto.subtle.importKey(
      'jwk',
      {kty: 'EC', crv: 'P-256', d: secret, x: toText(point.subarray(1, 33)), y: toText(point.subarray(33, 65))},
      curve,
      false,
      ['deriveBits']
    )
  } catch {
    throw refused()
  }
}

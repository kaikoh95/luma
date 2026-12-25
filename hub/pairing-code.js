import {createHmac,randomBytes} from 'node:crypto'

const alphabet='0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const compact=text=>text.replace(/[\s-]/g,'')
const valid=/^[0-9A-HJKMNP-TV-Z]{24}$/i

// The relay sees the routing pin. Derive the encryption secret independently
// so that knowing the pin never suffices to complete an invitation.
export function pairingSecrets(text){
  if(typeof text!=='string' || text.length>1024) return null
  const key=compact(text)
  if(!valid.test(key)) return null
  const derive=label=>createHmac('sha256',key.toUpperCase()).update('luma.pair.v1:'+label)
  // verifier signs the Mac in to the portal, so that one typed code does both.
  return {pin:derive('pin').digest('hex'),code:derive('code').digest('base64url'),verifier:derive('device').digest('base64url')}
}

export function appInvitation(){
  // Each independent random byte contributes five uniformly distributed bits.
  const key=Array.from(randomBytes(24),byte=>alphabet[byte & 31]).join('')
  return {...pairingSecrets(key),shortCode:key.match(/.{4}/g).join('-')}
}

// Require all five separators or none for codes in prose. Allowing any mix
// here also matches the last 24 digits of UUIDs in otherwise ordinary files.
export const groupedCode=/\b(?:[0-9A-HJKMNP-TV-Z]{24}|(?:[0-9A-HJKMNP-TV-Z]{4}[\s-]+){5}[0-9A-HJKMNP-TV-Z]{4})\b/i
export const privatePairing=text=>/luma:\/\/pair\?/i.test(text) || groupedCode.test(text) || valid.test(compact(text))

// An Ed25519 key pair in the forms of hostKeys() (Contract 4C), made from 32 bytes of random(seed).
import {createPrivateKey, createPublicKey} from 'node:crypto'

// The fixed PKCS8 head of an Ed25519 private key: the 32 bytes follow it.
const head = Buffer.from('302e020100300506032b657004220420', 'hex')

export function keyPair(random) {
  const privateKey = Buffer.concat([head, random(32)])
  const publicKey = createPublicKey(createPrivateKey({key: privateKey, format: 'der', type: 'pkcs8'}))
    .export({format: 'der', type: 'spki'})
    .toString('base64')
  return {publicKey, privateKey}
}

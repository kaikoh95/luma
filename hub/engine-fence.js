// @ts-check
// Contract 4C: the fence that keeps an old host out. `fence` is handed in at the start and read from nowhere.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as signBytes,
  verify as verifyBytes
} from 'node:crypto'
import {canonical, sha} from './engine-identity.js'

const refused = () => ({ok: false, code: 'coordinator_offline'})
const whole = value => Number.isSafeInteger(value) && value >= 0

const hostForm = ({workspace, epoch, machine, key}) => ['luma.host.v1', workspace, epoch, machine, key]
const proofForm = ({nonce, to}) => ['luma.proof.v1', nonce, to]
const messageForm = (machine, {id, op, body, epoch}) => ['luma.message.v1', machine, id, op, sha(body), epoch]

const signed = (form, privateKey) =>
  signBytes(
    null,
    Buffer.from(canonical(form)),
    createPrivateKey({key: privateKey, format: 'der', type: 'pkcs8'})
  ).toString('base64')

// False for anything that cannot be checked: no throw leaves this file from a value that came from outside.
function holds(form, signature, publicKey) {
  try {
    const key = createPublicKey({key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki'})
    return (
      key.asymmetricKeyType === 'ed25519' &&
      typeof signature === 'string' &&
      verifyBytes(null, Buffer.from(canonical(form())), key, Buffer.from(signature, 'base64'))
    )
  } catch {
    return false
  }
}

export function hostKeys() {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({format: 'der', type: 'spki'}).toString('base64'),
    privateKey: privateKey.export({format: 'der', type: 'pkcs8'})
  }
}

export function sign({workspace, epoch, machine, key}, privateKey) {
  const fields = {workspace, epoch, machine, key}
  return {v: 1, ...fields, signature: signed(hostForm(fields), privateKey)}
}

const statementFields = ['v', 'workspace', 'epoch', 'machine', 'key', 'signature']

export function verify(statement, root) {
  return (
    Boolean(statement) &&
    typeof statement === 'object' &&
    statement.v === 1 &&
    Object.keys(statement).length === statementFields.length &&
    statementFields.every(field => Object.hasOwn(statement, field)) &&
    whole(statement.epoch) &&
    ['workspace', 'machine', 'key'].every(field => typeof statement[field] === 'string') &&
    holds(() => hostForm(statement), statement.signature, root)
  )
}

export const prove = ({nonce, to}, {privateKey}) => signed(proofForm({nonce, to}), privateKey)

export function checkProof({nonce, to, proof, statement, root, workspace, atLeast}) {
  return (
    verify(statement, root) &&
    statement.workspace === workspace &&
    statement.epoch >= atLeast &&
    holds(() => proofForm({nonce, to}), proof, statement.key)
  )
}

export function fencedLink({link, epoch, statement, privateKey, fence}) {
  return {
    async send(machine, {id, op, body}, signal) {
      const message = {id, op, body, epoch: epoch()}
      if (fence) {
        message.statement = statement()
        message.proof = signed(messageForm(machine, message), privateKey)
      }
      return link.send(machine, message, signal)
    }
  }
}

export function guard({machine, workspace, fence, root, load, save, executor}) {
  // What the MESSAGE raises or confirms, with what has to be saved for it, or null where it is refused.
  function judged(message, authenticated) {
    const epoch = message?.epoch,
      held = load()
    if (!whole(epoch) || (held && epoch < held.epoch)) return null
    // Nothing accepted yet counts as below every number, so that the first one is judged and kept too.
    const higher = !held || epoch > held.epoch
    if (!fence) return higher && authenticated !== true ? null : {keep: higher, value: {epoch, key: null}}
    const {statement, proof} = message
    if (!verify(statement, root) || statement.workspace !== workspace || statement.epoch !== epoch) return null
    // An epoch that was saved without the fence has no key yet, and takes that of the first message that passes.
    const unkeyed = !higher && held.key === null
    if (!higher && !unkeyed && statement.key !== held.key) return null
    if (!holds(() => messageForm(machine, message), proof, statement.key)) return null
    return {keep: higher || unkeyed, value: {epoch, key: statement.key}}
  }
  return {
    // Nothing is awaited between the judgment and the save, so two messages cannot pass each other.
    /**
     * @param {any} message
     * @param {{authenticated?: boolean}} [options]
     */
    async receive(message, {authenticated} = {}) {
      const passed = judged(message, authenticated)
      if (!passed) return refused()
      if (passed.keep) save(passed.value)
      return executor.receive(message)
    },
    epoch: () => load()?.epoch ?? 0
  }
}

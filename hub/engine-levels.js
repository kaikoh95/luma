// @ts-check
// The choice that each level holds for one call (Contract E). The gate, turns.first and the launch all ask this, so
// that the card, the call and the launch name one route. Pure: it reads settings through the view and writes nothing.
// Contract 5.8 owns who writes them.

const isText = value => typeof value === 'string' && value.length > 0
const optional = value => value === null || isText(value)

// A choice is a card's {route, revision, effort, mode} or a setting's {machine, provider, model, effort, mode}.
// Anything else is no choice.
const chosen = value => {
  if (!value || typeof value !== 'object') return null
  const {route, revision, machine, provider, model, effort, mode} = value
  const named = isText(route) ? isText(revision) : isText(machine) && isText(provider) && optional(model)
  return named && optional(effort) && optional(mode) ? value : null
}

// Contract O, AN ASK THAT NAMES 'mac': whoever reads the input of an ask reads the own machine in place of the word.
// What is stored, and its digest, keep the word.
export const askOn = (action, input, own) =>
  action === 'luma.ask' && input?.machine === 'mac' ? {...input, machine: own} : input

export function levels(view, {action, chat, automation, machine, purpose}) {
  const read = (level, name) => (isText(name) ? chosen(view.setting('route.' + level + '.' + name)) : null)
  // A step of a workflow has its workflow's choice and never that of the chat.
  const saved = isText(automation) ? read('automation', automation) : read('chat', chat)
  return {
    saved,
    // Present only where saved is what the chat itself chose.
    ...(saved && !isText(automation) && {ofChat: true}),
    feature: read('feature', action),
    role: read('role', purpose),
    machineOverride: read('machine', machine)
  }
}

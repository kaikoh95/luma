// @ts-check
// When a request has no AI to answer it and the owner's yes is what could change that, this says so: which were
// found, which could answer after a yes, and why the others cannot. Pure: it reads the catalogue and writes nothing.
import {providerNames} from './provider-catalogue.js'

const PURPOSE = 'reasoning-only'
const OFF = 'Luma intelligence is off'

const answers = route => route.ready !== 'no' && route.available !== 'no'

/**
 * null: an AI can answer already, or Luma intelligence is off, so no card belongs here.
 * @param {{routes: (id: null) => any[], machine: (id: string) => any, bound: (id: string, provider: string) => any}} catalogue
 * @param {string} own the coordinator's machine
 */
export function aiNeeded(catalogue, own) {
  const routes = catalogue.routes(null).filter(route => route.type !== 'phone')
  if (routes.some(route => route.reason === OFF)) return null
  if (routes.some(route => route.holds.includes(PURPOSE) && route.allowed === 'yes' && answers(route))) return null
  const nameOf = id => catalogue.machine(id)?.name ?? id
  const found = [],
    unable = []
  for (const [id, all] of Map.groupBy(routes, route => route.host + '/' + route.provider)) {
    const {host, provider, type} = all[0]
    const row = {id, machine: host, machineName: nameOf(host), provider, type, label: providerNames[provider].label}
    const usable = all.find(route => route.holds.includes(PURPOSE) && answers(route))
    if (usable && type !== 'local') found.push({...row, to: catalogue.bound(host, provider)})
    else if (!usable) unable.push({...row, reason: all.find(route => route.reason)?.reason ?? null})
  }
  const needed = {machine: nameOf(own), found, unable}
  return {...needed, say: aiSentence(needed)}
}

const listed = names => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0])

// What a connected program is told, in words that it can pass on.
export function aiSentence({machine, found, unable}) {
  if (found.length) {
    const names = listed([...new Set(found.map(row => row.label))])
    const where = listed([...new Set(found.map(row => row.machineName))])
    return `Luma found ${names} on ${where} and needs the owner's yes to use one. Ask the owner to open Luma and allow it there, then check again.`
  }
  if (unable.length) {
    const first = unable[0]
    return `Luma found ${first.label} on ${first.machineName}, and it cannot answer now. Ask the owner to open Luma and set it right there, then check again.`
  }
  return `Luma has found no AI on ${machine}. Ask the owner to install one, start a local model or add a connection in Luma intelligence, then check again.`
}

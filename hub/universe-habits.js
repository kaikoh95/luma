// @ts-check
// What the person asks again and again, and what they correct again and again: which workflow Luma could propose.
// Pure, and it holds no model instructions.
import {termsOf} from './universe-index.js'

const DAY = 86_400_000
const WINDOW = 30 * DAY
// A message so soon after an answer, about something else, is taken as a correction of it.
const SOON = 600_000
const SAME = 0.6
const TIMES = 3
const CORRECTED = 2

const share = (a, b) => {
  const both = a.filter(term => b.includes(term)).length
  return both ? both / (a.length + b.length - both) : 0
}

/**
 * @typedef {{chat: string, at: number, text: string, ok: boolean, workflow: string | null, offered: boolean,
 *   next: {at: number, text: string} | null}} Asked One finished request of the owner's.
 * @param {{turns: Asked[], workflows: {id: string, title: string}[], known: string[], now: number}} given known: what
 *   was proposed or refused before, each as the words of it.
 * @returns {{sign: string, automation: string | null, turns: Asked[]} | null} automation: the workflow to change.
 */
export function habitOf({turns, workflows, known, now}) {
  const recent = turns
    .filter(one => one.at > now - WINDOW)
    .map(one => ({one, terms: termsOf(one.text)}))
    .sort((a, b) => a.one.at - b.one.at)
  const corrected = ({one, terms}) =>
    !!one.next && one.next.at - one.at < SOON && share(terms, termsOf(one.next.text)) < SAME
  const before = known.map(sign => sign.split(' '))

  for (const {id} of workflows) {
    const wrong = recent.filter(held => held.one.workflow === id && corrected(held))
    const sign = 'change:' + id
    if (wrong.length >= CORRECTED && !known.includes(sign))
      return {sign, automation: id, turns: wrong.map(held => held.one)}
  }

  const good = recent.filter(
    held => held.one.ok && !held.one.workflow && !held.one.offered && held.terms.length >= 3 && !corrected(held)
  )
  for (const first of good) {
    const group = good.filter(held => share(first.terms, held.terms) >= SAME)
    if (group.length < TIMES || new Set(group.map(held => Math.floor(held.one.at / DAY))).size < 2) continue
    if (before.some(sign => share(first.terms, sign) >= SAME)) continue
    const fits = workflows.some(({title}) => {
      const named = termsOf(title)
      return named.length && named.filter(term => first.terms.includes(term)).length * 2 >= named.length
    })
    if (!fits) return {sign: [...first.terms].sort().join(' '), automation: null, turns: group.map(held => held.one)}
  }
  return null
}

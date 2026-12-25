// @ts-check
// History in the portal: the requests of paired machines, their approvals and results, and confirming a proposal.
// The rows are those of luma.json, as the state of the computer carries them. Turns and scheduled runs are not here.

const WAITING = ['pending', 'running']

/** Those that need the person first, then what still runs, then the ten newest of the rest. */
export function requestsOf(state) {
  const jobs = state.jobs ?? []
  const open = jobs.filter(job => WAITING.includes(job.status))
  const needs = job => job.status === 'pending' && job.from === state.self && !job.approvedUntil && job.canReview
  return [
    ...open.filter(needs),
    ...open.filter(job => !needs(job)),
    ...jobs.filter(job => !WAITING.includes(job.status)).slice(0, 10)
  ]
}

/**
 * What a confirmation is bound to, or null where the request can no longer be run from this browser.
 * @param {any} state @param {string} id
 */
export function proof(state, id) {
  const job = state?.jobs?.find(row => row.id === id)
  const owner = state?.account?.id
  const device = state?.devices?.find(row => row.id === job?.target)
  if (!job || job.from !== state.self || job.status !== 'pending' || job.approvedUntil) return null
  if (job.fromAccountId && job.fromAccountId !== owner) return null
  if (job.canReview !== true || job.canApprove === false || typeof job.value !== 'string') return null
  if (!device?.online || device.shared !== false || device.platform === 'web' || device.accountId !== owner) return null
  if (!device.capabilities?.includes(job.action)) return null
  return JSON.stringify([job.id, job.createdAt, job.action, job.value, job.summary, job.target, device.name])
}

/**
 * @param {object} given
 * @param {any} given.host where the requests are listed
 * @param {() => any} given.state the last state of the computer
 * @param {(op: string, data: object, id: string) => Promise<any>} given.send
 * @param {(work: () => Promise<any>) => any} given.run the page's way to run a change
 * @param {(text: string, warn?: boolean) => void} given.say
 * @param {(question: {title: string, intro: string, action: string}) => boolean|Promise<boolean>} [given.ask]
 */
export function workspaceHistory({host, state, send, run, say, ask = question => /** @type {any} */ (globalThis).LumaModal.confirm(question)}) {
  let drawn = ''
  const make = (tag, text) => {
    const element = host.ownerDocument.createElement(tag)
    if (text != null) element.textContent = text
    return element
  }
  const button = (text, press) => {
    const element = make('button', text)
    element.type = 'button'
    element.className = 'minor'
    element.onclick = press
    return element
  }
  const machine = (data, id) => {
    const device = data.devices.find(row => row.id === id)
    return device ? (device.shared ? device.accountName + ' · ' : '') + device.name : 'Unavailable'
  }

  async function confirmRun(id) {
    const shown = state()
    const bound = proof(shown, id)
    if (!bound) return say('This request changed. Check it before running it.', true)
    const job = shown.jobs.find(row => row.id === id)
    const exact = job.summary?.includes(job.value) ? job.summary : job.summary + '\n\n' + job.value
    if (!(await ask({title: 'Run on ' + machine(shown, job.target) + '?', intro: exact, action: 'Run'}))) return
    return run(async () => {
      if (proof(state(), id) !== bound) return say('This request changed. Check it before running it.', true)
      await send('approve', {}, id)
    })
  }

  function card(data, job) {
    const element = make('article')
    element.dataset.job = job.id
    element.append(make('strong', job.summary), make('small', machine(data, job.target) + ' · ' + job.status))
    if (job.result) element.append(make('p', job.result))
    else if (job.status === 'pending')
      element.append(
        make('p', job.approvedUntil ? 'Approved. Waiting for the machine.' : 'Waiting for your review or the machine’s.')
      )
    if (job.status !== 'pending' || job.from !== data.self) return element
    if (proof(data, job.id))
      element.append(button('Run on ' + machine(data, job.target), () => confirmRun(job.id)))
    element.append(button('Cancel request', () => run(() => send('resolve', {status: 'cancelled'}, job.id))))
    return element
  }

  return {
    /** @param {any} data */
    render(data) {
      const requests = requestsOf(data)
      const stamp = JSON.stringify([requests, data.self, data.devices])
      if (stamp === drawn) return
      drawn = stamp
      host.replaceChildren(
        ...(requests.length ? requests.map(job => card(data, job)) : [make('p', 'No requests yet.')])
      )
    },
    reset() {
      drawn = ''
      host.replaceChildren()
    }
  }
}

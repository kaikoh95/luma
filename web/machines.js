// @ts-check
// The list of machines and the page of one, in the app and in the portal.
import icons from './icons.js'
import {loginPart} from './login-item.js'
import {meter} from './pool.js'
import {updatePart} from './self-update.js'
import {phoneSummary} from './sidebar.js'

/** @type {WeakMap<object, Map<string, {signature: string, node: any}>>} */
const drawn = new WeakMap()

// A node stays while what it was made from does, so that focus stays through the polls of state.
function arrange(parent, parts) {
  const held = drawn.get(parent)
  const next = new Map()
  const nodes = parts.map(([key, data, make]) => {
    const signature = JSON.stringify(data)
    const old = held?.get(key)
    const node = old?.signature === signature ? old.node : make()
    next.set(key, {signature, node})
    return node
  })
  drawn.set(parent, next)
  for (const node of [...parent.children]) if (!nodes.includes(node)) node.remove()
  nodes.forEach((node, at) => {
    if (parent.children[at] !== node) parent.insertBefore(node, parent.children[at] ?? null)
  })
}

function element(document, tag, className, ...children) {
  const node = document.createElement(tag)
  node.className = className
  node.append(...children)
  return node
}

function button(document, className, run, ...children) {
  const node = element(document, 'button', className, ...children)
  node.type = 'button'
  node.onclick = run
  return node
}

function glyph(document, name, className = 'machine-glyph') {
  const node = element(document, 'span', className)
  node.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
  return node
}

const shape = device =>
  ['ios', 'android'].includes(device.platform) ? 'Smartphone' : device.platform === 'macos' ? 'Laptop' : 'Monitor'
const rowOf = (state, device) => state.pool?.machines?.find(row => row.id === device.id)
const stateLine = (device, row) =>
  [
    row?.coordinator && 'Coordinator',
    device.online ? 'Online' : 'Offline',
    device.shared && `${device.accountName} shared`
  ]
    .filter(Boolean)
    .join(' · ')
/** @returns {[any[], any[]]} what stands beside the name, and the part of the update */
const beside = (device, row, extra, update) => [
  extra?.(device, row) ?? [],
  update ? updatePart(device, row, update) : []
]
const looks = more => more.flat().map(node => [node.tagName, node.dataset?.do, node.textContent])
const sides = (document, [extra, update]) => [
  element(document, 'div', 'machine-extra', ...extra),
  element(document, 'div', 'machine-extra machine-update', ...update)
]

function words(document, tag, device, row) {
  return element(
    document,
    'span',
    'machine-words',
    element(document, tag, 'machine-name', device.name),
    element(document, 'span', 'meta', stateLine(device, row))
  )
}

/**
 * @param {any} host
 * @param {{state: any, open: (id: string) => void, extra?: (device: any, row: any) => any[] | null,
 *   update?: Parameters<typeof updatePart>[2]}} given
 */
export function machineList(host, {state, open, extra, update}) {
  const document = host.ownerDocument
  host.classList.add('machine-list-host')
  const devices = state.devices
    .filter(device => device.platform !== 'web')
    .sort((a, b) => Number(!!rowOf(state, b)?.coordinator) - Number(!!rowOf(state, a)?.coordinator))
  arrange(host, [
    ['title', 0, () => element(document, 'div', 'list-title', element(document, 'h2', '', 'Machines'))],
    devices.length
      ? ['list', 0, () => element(document, 'div', 'machine-list')]
      : ['none', 0, () => element(document, 'p', 'meta', 'No machine is connected yet.')]
  ])
  const list = host.querySelector('.machine-list')
  if (!list) return
  arrange(
    list,
    devices.map(device => {
      const row = rowOf(state, device)
      const more = beside(device, row, extra, update)
      return [
        device.id,
        [device.name, device.platform, stateLine(device, row), row?.luma, looks(more)],
        () =>
          element(
            document,
            'div',
            'machine-row',
            button(
              document,
              'machine-open',
              () => open(device.id),
              glyph(document, shape(device)),
              words(document, 'span', device, row)
            ),
            ...sides(document, more)
          )
      ]
    })
  )
}

/**
 * @param {any} host
 * @param {{state: any, id: string, back: () => void, extra?: (device: any, row: any) => any[] | null,
 *   settings?: any[] | null, access?: any[] | null,
 *   update?: Parameters<typeof updatePart>[2] & {local?: boolean, desktop?: (id: string) => any}}} given
 */
export function machinePage(host, {state, id, back, extra, settings, access, update}) {
  const document = host.ownerDocument
  host.classList.add('machine-page')
  const all = () =>
    button(document, 'btn quiet machine-back', back, glyph(document, 'ChevronLeft', ''), 'Constellation')
  const device = state.devices.find(one => one.id === id && one.platform !== 'web')
  if (!device)
    return arrange(host, [
      ['gone', 0, () => element(document, 'p', 'meta', 'This machine is no longer connected.')],
      ['back', 0, all]
    ])
  const row = rowOf(state, device)
  const reserve = state.pool?.reserve
  const more = beside(device, row, extra, update)
  const phone = phoneSummary(device)
  const own = !device.shared && device.accountId === state.account?.id
  const login =
    update && own && state.account?.id === 'owner' && device.platform === 'macos' && device.online
      ? row?.luma?.login
      : null
  const parts = [
    ['back', 0, all],
    [
      'head',
      [device.id, device.name, device.platform, stateLine(device, row), row?.luma, looks(more)],
      () =>
        element(
          document,
          'div',
          'machine-head',
          glyph(document, shape(device)),
          words(document, 'h2', device, row),
          ...sides(document, more)
        )
    ],
    ...(login ? [['login', [device.id], () => loginPart(document, device, /** @type {any} */ (update))]] : []),
    [
      'readings',
      [device.id, row?.metrics, row?.usage, row?.pressure, row?.sampledAt, reserve, phone, device.shared],
      () => readings(document, device, row, reserve, phone)
    ]
  ]
  if (row?.coordinator && reserve)
    parts.push([
      'reserves',
      [reserve, looks(settings ?? [])],
      () =>
        element(
          document,
          'div',
          'machine-reserves',
          element(
            document,
            'p',
            'meta',
            `Reserves · CPU ${reserve.cpu}% · Memory ${reserve.memory}% · Storage warning at ${reserve.disk}% free`
          ),
          ...(settings ?? [])
        )
    ])
  if (access?.length)
    parts.push(['access', [device.id, looks(access)], () => element(document, 'div', 'machine-access', ...access)])
  if (state.engine?.agents && own && ['macos', 'windows', 'linux'].includes(device.platform))
    parts.push([
      'agents',
      0,
      () => {
        const node = element(document, 'div', '')
        node.id = 'connected-agents'
        return node
      }
    ])
  const stood = host.querySelector('.machine-login')
  arrange(host, parts)
  if (login) {
    const part = host.querySelector('.machine-login')
    if (!stood) part.reset()
    part.show(login)
  }
}

function readings(document, device, row, reserve, phone) {
  const node = element(document, 'div', 'machine-readings')
  if (row?.metrics && row.usage && reserve) {
    const meters = element(document, 'div', 'resources')
    meters.innerHTML = ['cpu', 'memory', 'disk'].map(key => meter(key, row, reserve)).join('')
    node.append(meters)
  } else if (!phone && !device.shared)
    node.append(element(document, 'p', 'meta', 'Open the latest Luma app on this machine to refresh its readings.'))
  if (row?.sampledAt)
    node.append(element(document, 'p', 'meta', `Updated ${new Date(row.sampledAt).toLocaleTimeString()}`))
  if (phone) node.append(element(document, 'p', 'meta', phone))
  return node
}

// One call of hub/engine-transfer.js in a process of its own, which ends itself by its own process ID at a named
// point: after a step, or right after the portal took the promotion. All of it is synthetic.
// The parent gives LUMA_TRANSFER_CHILD = {run:'restore'|'move'|'accept', at, fence, portalFile, dir, ...what the
// run takes}. The ports and names of the hosts are exported for the tests too.
import * as actions from '../../hub/action-registry.js'
import * as contract from '../../hub/engine-contract.js'
import { startHost } from '../../hub/engine-host.js'
import * as identity from '../../hub/engine-identity.js'
import * as operations from '../../hub/engine-operations.js'
import { accept, prepareMove, restore } from '../../hub/engine-transfer.js'
import { hostSecrets } from '../../hub/host-secrets.js'
import { clock as scriptedClock } from './clock.js'
import { doubles } from './doubles.js'
import { fixture } from './fixture.js'
import { portal as simulatedPortal } from './portal.js'
import { products } from './products.js'
import { presence } from './web.js'

export const program = '1.0.0'
export const account = fixture.accounts[0].id
export const workspace = fixture.workspaces[0].id

export function portsFor (clock) {
  const stand = doubles({ lib: { contract, identity, operations, registry: actions } })
  return { link: stand.ports.link, catalogue: stand.ports.catalogue, models: stand.ports.models,
    web: stand.ports.web, products: products({ clock }), presence: presence(), clock }
}

async function child ({ run, at, fence, portalFile, dir, ...asked }) {
  const clock = scriptedClock({ at: fixture.at })
  const end = () => process.kill(process.pid, 'SIGKILL')
  const onStep = name => { if(name === at) end() }
  const real = simulatedPortal({ workspace, fence, clock, file: portalFile })
  const portal = { ...real, promote: async values => {
    const answer = await real.promote(values)
    if(at === 'promoted' && answer.ok) end()
    return answer
  } }
  const secrets = hostSecrets({ dir })
  if(run === 'restore') await restore({ ...asked, dir, secrets, portal, fence, program, onStep })
  else if(run === 'accept') await accept({ ...asked, dir, secrets, portal, fence, onStep })
  else {
    const host = await startHost({ dir, secrets, portal, fence, program, account, workspace, ports: portsFor(clock) })
    await prepareMove({ ...asked, host, onStep })
  }
  process.exit(3)
}

if(process.env.LUMA_TRANSFER_CHILD) await child(JSON.parse(process.env.LUMA_TRANSFER_CHILD))

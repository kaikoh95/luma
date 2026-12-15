// Only synthetic session metadata over the intercepted owner transport.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,settled,refresh,history})=>{
  const revision=history().revision
  const calls=[]
  let hold
  hub.readTmux=async({countOnly})=>{
    calls.push(countOnly)
    if(hold && !countOnly){hold.started.resolve();await hold.done.promise}
    return {inventory:{checkedAt:new Date().toISOString(),total:1,attached:1,
      ...(!countOnly?{sessions:[{name:'private-label',attached:true,windows:2}]}:{})}}
  }
  await page.goto(site+'/workspace#machines')
  await settled()
  const open=page.getByRole('button',{name:'tmux sessions',exact:true})
  await open.waitFor()
  assert.deepEqual(calls,[])
  await open.click()
  const dialog=page.getByRole('dialog',{name:'tmux sessions'})
  const button=name=>dialog.getByRole('button',{name,exact:true})
  const label=dialog.getByText('private-label')
  await button('Show names').waitFor()
  assert.deepEqual(calls,[true])
  assert.equal(await label.count(),0)
  await button('Show names').click()
  await label.waitFor()
  assert.deepEqual(calls,[true,false])
  await button('Hide names').click()
  await label.waitFor({state:'detached'})
  await button('Close').click()
  await refresh()
  assert.equal(await page.locator('dialog.session-view').count(),0)
  await open.click()
  hold={started:Promise.withResolvers(),done:Promise.withResolvers()}
  await button('Show names').click()
  await hold.started.promise
  await page.evaluate(()=>location.hash='usage')
  await dialog.waitFor({state:'detached'})
  hold.done.resolve()
  await refresh()
  assert(!(await page.locator('body').textContent()).includes('private-label'))
  assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('private-label')))
  assert.equal(history().revision,revision)
})
console.log('Passed on-demand owner inventory through the encrypted browser link and navigation during a read.')

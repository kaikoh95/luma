// The function that mails an invitation, with the database and the mail provider scripted. All values are made up.
import assert from 'node:assert/strict'
import test from 'node:test'

// Loaded by URL, so that the type check of the JavaScript does not take in the function's TypeScript.
const {handle} = await import(new URL('../../supabase/functions/luma-invite/handler.ts', import.meta.url).href)

const settings = {
  SUPABASE_URL: 'https://made-up.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'made-up-service-key',
  RESEND_API_KEY: 'made-up-mail-key',
  LUMA_INVITE_FROM: 'Luma <luma@example.com>',
  LUMA_PORTAL: 'https://luma.example.com',
  LUMA_INVITE_KEY: 'made-up-invite-key'
}
const invite = {
  owner: 'a'.repeat(64),
  inviter: {name: 'Sam <b>\u202e', email: 'sam@example.com'},
  to: 'friend@example.com',
  code: '0123456789ABCDEFGHJKMNPQ',
  machines: ['Studio & <i>Mini</i>'],
  level: 'view'
}

async function ask({body = invite, key = 'made-up-invite-key', env = {}, limit = 'ok'} = {}) {
  const calls = []
  const all = {...settings, ...env}
  const response = await handle(
    new Request('https://made-up.supabase.co/functions/v1/luma-invite', {
      method: 'POST',
      headers: {Authorization: 'Bearer ' + key},
      body: JSON.stringify(body)
    }),
    name => all[name],
    async (url, options) => {
      calls.push({url: String(url), body: JSON.parse(options.body)})
      return Response.json(calls.length === 1 ? limit : {id: 'made-up'})
    }
  )
  return {status: response.status, body: await response.json().catch(() => null), calls}
}

test('a wrong key, a missing setting and a limit send nothing', async () => {
  for (const [wanted, given] of [
    [401, {key: 'another-key'}],
    [503, {env: {LUMA_INVITE_KEY: ''}}],
    [503, {env: {LUMA_PORTAL: ''}}],
    [400, {body: {...invite, code: 'short'}}],
    [400, {body: {...invite, machines: ['x'.repeat(9000)]}}]
  ]) {
    const {status, calls} = await ask(given)
    assert.equal(status, wanted)
    assert.equal(calls.length, 0)
  }
  const held = await ask({limit: 'soon'})
  assert.deepEqual([held.status, held.body, held.calls.length], [429, {reason: 'soon'}, 1])
})

test('names are escaped and the link is of the portal in the settings', async () => {
  const {status, calls} = await ask({body: {...invite, portal: 'https://elsewhere.example.com'}})
  assert.equal(status, 200)
  const mail = calls[1].body
  assert.equal(mail.to, 'friend@example.com')
  assert.equal(mail.subject, 'Sam <b> invited you to Luma')
  assert.doesNotMatch(mail.html, /<b>|<i>|\u202e|elsewhere/)
  assert.match(mail.html, /Studio &#38; &#60;i&#62;Mini/)
  assert.match(mail.text, /https:\/\/luma\.example\.com\/workspace#join=0123456789ABCDEFGHJKMNPQ\n/)
})

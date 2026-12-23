import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {passport, createSurfaces} from '../hub/engine-surfaces.js'

const portal = 'https://luma.kaikoh.io'
const make = () => createSurfaces({portal, hosts: ['https://consent.example']})
const own = {ok: false, code: 'unsupported', at: 'own-surface'}
const unfit = {ok: false, code: 'unsupported', at: 'address'}
const answers = (values, expected) => {
  const {address} = make()
  for (const value of values) assert.deepEqual(address(value), expected, String(value).slice(0, 80))
}
const passes = values => {
  const {address} = make()
  for (const value of values) {
    const url = new URL(value)
    assert.deepEqual(address(value), {ok: true, origin: url.origin, href: url.href}, value)
  }
}

test('the portal, its www form, its pages, a stated 443 and upper case are own surfaces', () => {
  answers([
    'https://luma.kaikoh.io', 'https://www.luma.kaikoh.io/', 'https://luma.kaikoh.io/chat/1?x=2#y',
    'https://luma.kaikoh.io:443/', 'HTTPS://LUMA.KAIKOH.IO/Chat'
  ], own)
  // A portal given with www is also refused without it.
  assert.deepEqual(createSurfaces({portal: 'https://www.self.example'}).address('https://self.example/a'), own)
})

test('the Passport pages /, /account and /login are own surfaces, and the constant equals the origin of the sign-out address in the site', () => {
  answers(['https://kaikoh.io/', 'https://kaikoh.io/account', 'https://kaikoh.io/login', 'https://www.kaikoh.io/login'], own)
  const source = readFileSync(new URL('../site/public/passport-session.js', import.meta.url), 'utf8')
  const found = source.match(/export const logoutURL\s*=\s*'([^']+)'/)
  assert.ok(found, 'logoutURL is in the site')
  assert.equal(passport, new URL(found[1]).origin)
})

test('the consent host of the list is an own surface', () => {
  answers(['https://consent.example/', 'https://www.consent.example/grant'], own)
})

test('loopback by name, by number in every notation and over IPv6, a Tailscale address, http, another port, a trailing dot, view-source:, blob:, about:blank and luma: are refused', () => {
  answers([
    'https://localhost/', 'https://LOCALHOST/', 'https://app.localhost/', 'https://localhost.localdomain/',
    'https://127.0.0.1/', 'https://127.1/', 'https://2130706433/', 'https://0x7f000001/', 'https://0x7f.0.0.1/',
    'https://0177.0.0.1/', 'https://127.0.0.1./', 'https://%31%32%37.0.0.1/', 'https://１２７.０.０.１/', 'https://0.0.0.0/',
    'https://[::1]/', 'https://[0:0:0:0:0:0:0:1]/', 'https://[::ffff:127.0.0.1]/', 'https://[fe80::1]/',
    'https://100.64.0.1/', 'https://mac.tail1234.ts.net/', 'https://ts.net/', 'http://100.64.0.1:9443/',
    'http://site.example/', 'http://luma.kaikoh.io/', 'https://site.example:8443/', 'https://luma.kaikoh.io:9043/',
    'https://site.example./', 'https://luma.kaikoh.io./',
    'view-source:https://luma.kaikoh.io/', 'blob:https://luma.kaikoh.io/0000', 'about:blank', 'chrome-error://chromewebdata/', 'luma:open',
    'https://user@site.example/', 'https://:secret@site.example/',
    'https://printer/', 'https://a.local/', 'https://a.internal/', 'https://a.intranet/', 'https://a.home/', 'https://a.lan/',
    'https://a.private/', 'https://a.corp/', 'https://1.0.0.127.in-addr.arpa/', 'https://a.onion/',
    '', 'site.example', 'https://', `https://site.example/${'a'.repeat(2000)}`,
    undefined, null, 7, {}, ['https://site.example/'], new URL('https://site.example/')
  ], unfit)
})

test('docs.kaikoh.io, luma.kaikoh.io.example and an ordinary site pass', () => {
  passes([
    'https://docs.kaikoh.io/', 'https://luma.kaikoh.io.example/', 'https://site.example/a?b=1#c',
    'https://site.example:443/', 'https://local.example/', 'https://notts.net/', 'https://home.example.com/'
  ])
  const longest = `https://site.example/${'a'.repeat(2000 - 'https://site.example/'.length)}`
  assert.equal(make().address(longest).ok, true)
})

test('Luma by name and by bundle, every listed browser and an empty name are refused, and TextEdit passes', () => {
  const {app} = make()
  const at = place => ({ok: false, code: 'unsupported', at: place})
  for (const application of ['Luma', 'LUMA', 'Lu-ma', 'Luma Dev'])
    assert.deepEqual(app({application}), at('own-surface'), application)
  for (const bundle of ['local.luma', 'local.luma.mac', 'Local.Luma.Launcher'])
    assert.deepEqual(app({application: 'TextEdit', bundle}), at('own-surface'), bundle)
  for (const application of [
    'Safari', 'Google Chrome', 'Chromium', 'DuckDuckGo Browser', 'Firefox', 'msedge', 'Microsoft Edge', 'Brave', 'Vivaldi',
    'Opera', 'Comet', 'WebKit', 'Arc', 'A.R.C.'
  ]) assert.deepEqual(app({application}), at('application'), application)
  for (const application of ['', '   ', undefined, null, 7, {}])
    assert.deepEqual(app({application}), at('application'), String(application))
  assert.deepEqual(app(), at('application'))
  assert.deepEqual(app(null), at('application'))
  // own-surface is judged before the browser and the empty name.
  assert.deepEqual(app({application: 'Luma Browser'}), at('own-surface'))
  assert.deepEqual(app({application: '', bundle: 'local.luma'}), at('own-surface'))
  assert.deepEqual(app({application: 'TextEdit'}), {ok: true})
  assert.deepEqual(app({application: 'TextEdit', bundle: 'com.apple.TextEdit'}), {ok: true})
  assert.deepEqual(app({application: 'Archive Utility', bundle: 'local.lumax'}), {ok: true})
})

test('a portal that is no https origin stops the start', () => {
  for (const value of [undefined, '', 'luma.kaikoh.io', 'http://luma.kaikoh.io', 'https://luma.kaikoh.io/path',
    'https://luma.kaikoh.io?q=1', 'https://user@luma.kaikoh.io', 'blob:https://luma.kaikoh.io/0000', 7])
    assert.throws(() => createSurfaces({portal: value}), String(value))
  assert.throws(() => createSurfaces({portal, hosts: ['http://consent.example']}))
  const surfaces = createSurfaces({portal: `${portal}/`})
  assert.equal(Object.isFrozen(surfaces), true)
  assert.deepEqual(surfaces.address(portal), own)
})

test('a name in full-width letters is judged by the letters they stand for', () => {
  const {app} = make()
  assert.deepEqual(app({application: 'Ｌｕｍａ'}), {ok: false, code: 'unsupported', at: 'own-surface'})
  assert.deepEqual(app({application: 'Ｓａｆａｒｉ'}), {ok: false, code: 'unsupported', at: 'application'})
})

test('a name that holds no letter or digit is refused', () => {
  const {app} = make()
  for (const application of ['---', '\u200b'])
    assert.deepEqual(app({application}), {ok: false, code: 'unsupported', at: 'application'}, JSON.stringify(application))
})

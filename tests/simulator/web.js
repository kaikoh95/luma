// The web, presence and authority ports of Contract P over made-up pages.
import {createHash} from 'node:crypto'
import {BlockList,isIP} from 'node:net'

// The address rules of hub/agent-public-page.js:9-36, written again because that file loads hub/core.js.
// The made-up pages stand under test, example and invalid, so those three are not private here.
const maxURL=495
const privateSuffix=/(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|ts\.net)$/i
const restricted=/(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i
const opaque=/(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i

function safePart(raw){
  const part=decodeURIComponent(raw).normalize('NFKC')
  return part!=='.' && part!=='..' && /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
    !restricted.test(part) && !opaque.test(part)
}

// The raw value is read too: URL drops an explicit :443, empty credentials and traversal segments.
function allowed(value){
  if(typeof value!=='string' || value.length>maxURL || !value.isWellFormed() || /[\s\\?#\p{C}]/u.test(value)) return false
  const match=/^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(value)
  if(!match) return false
  try{
    const url=new URL(value), host=url.hostname
    return url.href.length<=maxURL && host===match[1].toLowerCase() && host.length<=253 &&
      /\.[a-z]{2,63}$/.test(host) && !isIP(host) && !privateSuffix.test(host) &&
      host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) && safePart(label)) &&
      !url.pathname.includes('//') && (match[2]??'').split('/').every(safePart)
  }catch{ return false }
}

// The globally routable addresses, as hub/agent-public-page.js:40-52 has them.
const blocked=new BlockList()
for(const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['168.63.129.16',32],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.31.196.0',24],['192.52.193.0',24],
  ['192.88.99.0',24],['192.168.0.0',16],['192.175.48.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],
  ['224.0.0.0',3]]) blocked.addSubnet(ip,bits)
for(const [ip,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['2620:4f:8000::',48],['3fff::',20]])
  blocked.addSubnet(ip,bits,'ipv6')
const routable=ip=>isIP(ip)===4?!blocked.check(ip):/^[23][a-f0-9]{3}:/i.test(ip) && !blocked.check(ip,'ipv6')

const refused=code=>({ok:false,code})

export function web(pages,{clock}={}){
  let fetches=0
  return {
    async fetch(address){
      if(!allowed(address)) return refused('invalid_input')
      fetches++
      let at=address
      // every rule holds again at each hop, and there are 3 hops at most
      for(let hops=0;hops<=3;hops++){
        if(!allowed(at)) return refused('invalid_input')
        const page=pages.find(one=>one.address===at)
        if(!page) return refused('unsupported')
        if(page.resolves!==undefined && !routable(page.resolves)) return refused('invalid_input')
        if(page.redirect===undefined){
          const bytes=Buffer.from(page.text)
          return {ok:true,text:page.text,bytes:bytes.length,
            sha:'sha256:'+createHash('sha256').update(bytes).digest('hex'),at:clock?.now()??0}
        }
        at=page.redirect
      }
      return refused('invalid_input')
    },
    counts:()=>({fetches})
  }
}

// `set` is live: a way in that is set to false proves nothing until it is set back.
export const presence=(set={})=>({
  check(channel){
    const ok=Boolean(channel.proof) && set[channel.via]!==false
    return {ok,proofClass:ok?channel.proof:'none'}
  }
})

export function authority({epoch,revocations=[]}){
  const list=structuredClone(revocations)
  return {
    epoch:()=>epoch,
    revocations:()=>structuredClone(list),
    raise:()=>++epoch,
    revoke(revocation){ list.push(structuredClone(revocation)) }
  }
}

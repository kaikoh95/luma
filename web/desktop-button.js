// Only a direct, single-button request. No inference from a conversation,
// a provider response, the foreground app, or text seen on a screen.
export function explicitButton(text){
  if(typeof text!=='string' || text.length>1000 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return
  const intent=/^(?:please +)?(?:click|tap) +(?:on +)?(?:the +)?(.+)$/i.exec(text.trim())
  if(!intent) return
  const quoted=/^(?:button +)?(?:"([^"]+)"|“([^”]+)”|'([^']+)')(?: +button)?[.!]?$/i.exec(intent[1])
  const plain=/^([\p{L}\p{N}][\p{L}\p{N} &-]*) +button[.!]?$/iu.exec(intent[1])
  const label=(quoted?.slice(1).find(Boolean)||plain?.[1])?.normalize('NFC')
  if(label && label.trim()===label && label.length<=96 && !/\b(?:and then|then click|then tap)\b/i.test(label)) return label
}

// The host platform comes from the verified turn. A conditional iPhone
// trust check may also need a USB accessory check on the connected Mac.
// Expand only the known device guidance, never arbitrary worker text.
export const macAccessory='If your Mac asks to connect a USB accessory, review the request on your Mac.'
export const appleTrust=device=>'If your '+device+' asks whether to trust this computer, review the request there.'
export function macConnection(h,platform){
  if(platform!=='macos' || h?.nativeStep!==true || h.kind!=='manual') return
  if(h.message===macAccessory) return macAccessory
  for(const name of ['iPhone','iPad']){
    const phone=appleTrust(name)
    if(h.message===phone || h.message===macAccessory+' '+phone) return macAccessory+' '+phone
  }
}

// The verified prompt remains unchanged. Present where each step can be reviewed.
export function connectionMessage(connection,remote){
  const desktop=remote?'Use Desktops → Desktops to check the Mac for a USB accessory prompt.':
    'On this Mac, review any USB accessory prompt.'
  const phone=connection.slice(macAccessory.length).trim()
  return [desktop,phone].filter(Boolean).join(' ')
}

// Offer the viewer only for desktop steps. “Trust this computer” is
// typically shown on the phone, even when the host is a Mac.
export function nativeDesktopStep(h){
  if(h?.kind!=='manual' || h.nativeStep!==true || typeof h.message!=='string') return false
  const text=h.message.replace(/\btrust (?:this|the) computer\b/gi,'')
  return /\b(?:mac(?:os)?|finder|desktop|windows|linux|computer|pc)\b/i.test(text) &&
    !/\b(?:private|password|passcode|pin|sign[ -]?in|log[ -]?in|verification code|credentials?|unlock|secret)\b/i.test(text)
}

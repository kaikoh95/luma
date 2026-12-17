// Only a transient, viewport-sized JPEG can accompany a paused public tab.
// Keep this bound small enough for ten or fewer 16 KiB machine polls.
export const frameLimit=144000
export const browserErrorStatus=code=>Number.isInteger(code) && code>=400 && code<=599
export function validFrame(value){
  if(typeof value!=='string' || value.length>frameLimit || value.length%4 ||
    !/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)) return false
  const image=Buffer.from(value,'base64')
  if(image.at(-2)!==255 || image.at(-1)!==217) return false
  // Inspect the JPEG dimensions before forwarding a remote frame.
  for(let i=2;i+9<image.length && image[i]===255;){
    const marker=image[i+1],size=image.readUInt16BE(i+2)
    if(size<2 || i+2+size>image.length) return false
    if(marker===0xc0 || marker===0xc2){
      const height=image.readUInt16BE(i+5),width=image.readUInt16BE(i+7)
      return size>=8 && height>0 && height<=800 && width>0 && width<=1280
    }
    if(marker===0xda) break
    i+=2+size
  }
  return false
}

// Exclude fields and subdocuments at capture time, including ones added
// after the DOM check. Never save to disk or attach a frame to model input.
// Preserve decorative icons and the site's own backgrounds. Opaque boxes
// over every aria-hidden node used to blank out whole toolbars. Only fixed
// search captions may be drawn from input attributes, never entered values.
const caption='[type="submit"]:is([value="Search" i],[value="Google Search" i],[value="Search Google" i],[value="Find" i])'
const hidden='input:not('+caption+'),textarea,select,iframe,frame,object,embed,output,'+
  'canvas,video,audio,datalist,[contenteditable],[role="textbox"],[role="searchbox"],[role="combobox"],'+
  '[inert],[hidden],svg text,svg foreignObject'
export async function publicFrame(page,masks=[]){
  const size=page.viewportSize()
  if(!size || size.width>1280 || size.height>800) return
  // Keep the layout intact, hiding only the matching text containers.
  // Recheck the paths and viewport after capture in BrowserControls.
  if(masks.some(path=>!path.length || path.some(n=>!Number.isSafeInteger(n) || n<1))) return
  const omit=masks.map(path=>'body'+path.map(n=>'>:nth-child('+n+')').join('')).join(',')
  const options={type:'jpeg',scale:'css',timeout:1500,
    // A site can override a stylesheet with inline !important rules.
    // Cover any fragment that is still visible at screenshot time.
    ...(omit?{mask:[page.locator(omit).filter({visible:true})],maskColor:'#788387'}:{}),
    style:(omit?omit+'{opacity:0!important;visibility:hidden!important}':'')+
      ':is('+hidden+'){opacity:0!important} *::before,*::after{visibility:hidden!important}'+
      '[aria-hidden="true"],[aria-hidden="true"] *{-webkit-text-fill-color:transparent!important;text-shadow:none!important}'}
  let image=await page.screenshot({...options,quality:62})
  // Keep detailed pages within the existing transport budget. Both reads
  // are covered by the same public-page and layout checks in BrowserControls.
  if(image.length>frameLimit*3/4) image=await page.screenshot({...options,quality:32})
  if(image.length>frameLimit*3/4) return
  const value=image.toString('base64')
  if(validFrame(value)) return value
}

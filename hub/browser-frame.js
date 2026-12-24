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

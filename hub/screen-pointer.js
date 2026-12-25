// Coordinate input is scoped to the current shared surface. `drag` carries both ends in one command. The three
// messages of a live drag hold the button on a Mac, which lets it go by itself where they stop.
const point=value=>Number.isFinite(value) && value>=0 && value<=1
const operations=new Set(['click','rightClick','doubleClick','secondClick','middleClick','move','drag'])
const live=new Set(['dragStart','dragMove','dragEnd'])

export function screenPointer(input){
  const {op,x,y,endX,endY}=input||{}
  if(live.has(op)) return Object.keys(input).length===3 && point(x) && point(y)?{op,x,y}:undefined
  if(!operations.has(op) || !point(x) || !point(y)) return
  if(op!=='drag') return {op,x,y}
  if(point(endX) && point(endY)) return {op,x,y,endX,endY}
}

// Coordinate input is scoped to the current shared surface. A drag carries
// both ends in one command so a dropped relay packet cannot hold a button.
const point=value=>Number.isFinite(value) && value>=0 && value<=1
const operations=new Set(['click','rightClick','doubleClick','secondClick','middleClick','move','drag'])

export function screenPointer(input){
  const {op,x,y,endX,endY}=input||{}
  if(!operations.has(op) || !point(x) || !point(y)) return
  if(op!=='drag') return {op,x,y}
  if(point(endX) && point(endY)) return {op,x,y,endX,endY}
}

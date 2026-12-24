// The one player for a take, a saved recording and a video (Contract 5.12).
// All times are in seconds. It never starts by itself and never shows a place
// that the element's seekable ranges do not name.
import icons from './icons.js'

const SPEEDS=[0.75,1,1.25,1.5,1.75,2]
// A seek past any end makes a browser read a file that names no length.
const PAST_END=1e101
const MOVES=new Set(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'])

const glyph=name=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[name]+'</svg>'
const length=value=>Number.isFinite(value) && value>0?value:null

function stamp(seconds){
  const whole=Math.floor(seconds),hours=Math.floor(whole/3600),minutes=Math.floor(whole/60)%60
  const rest=String(whole%60).padStart(2,'0')
  return hours?hours+':'+String(minutes).padStart(2,'0')+':'+rest:minutes+':'+rest
}

// The parts of 0..end that can be sought, from a TimeRanges.
function spansOf(ranges,end){
  const spans=[]
  for(let i=0;i<ranges.length;i++){
    const from=Math.max(0,ranges.start(i)),to=Math.min(end??Infinity,ranges.end(i))
    if(to>from && Number.isFinite(to)) spans.push([from,to])
  }
  return spans
}

function nearest(spans,seconds){
  let best=null
  for(const [from,to] of spans){
    const place=Math.min(to,Math.max(from,seconds))
    if(best===null || Math.abs(place-seconds)<Math.abs(best-seconds)) best=place
  }
  return best
}

export function createPlayer({kind,label,source,duration=null,onTime}){
  const element=document.createElement('div')
  element.className='luma-player'
  element.dataset.kind=kind
  element.contentEditable='false'
  element.setAttribute('role','group')
  element.setAttribute('aria-label',label)

  const make=(tag,attributes={},parent=element)=>{
    const node=document.createElement(tag)
    for(const [name,value] of Object.entries(attributes)) node.setAttribute(name,value)
    parent.append(node)
    return node
  }
  const media=make(kind==='video'?'video':'audio',{preload:'metadata',playsinline:''})
  const bar=make('div',{class:'luma-player-bar'})
  const toggle=make('button',{type:'button',class:'luma-player-toggle'},bar)
  const scrub=make('input',{type:'range',class:'luma-player-time',min:'0',max:'0',step:'any','aria-label':'Time'},bar)
  const clock=make('span',{class:'luma-player-clock'},bar)
  const loudness=make('label',{class:'luma-player-volume'},bar)
  loudness.innerHTML=glyph('Volume2')
  const volume=make('input',{type:'range',min:'0',max:'1',step:'0.05','aria-label':'Volume'},loudness)
  const speed=make('select',{class:'luma-player-speed','aria-label':'Speed'},bar)
  for(const rate of SPEEDS) speed.add(new Option(rate+'×',String(rate),rate===1,rate===1))
  const status=make('p',{class:'luma-player-status',role:'status'})
  const exported=make('a',{class:'luma-player-export'})
  exported.innerHTML=glyph('Download')+'<span>Export</span>'

  let url=null          // what the element plays
  let own=null          // an object URL made here, to be revoked here
  let given             // the source as the caller passed it
  let hint=length(duration)
  let wanted=null       // a time asked for before it could be reached
  let probe='idle'      // 'idle' | 'reading' | 'done'
  let failed=false,scrubbing=false,disposed=false

  // iOS keeps the volume to the device's buttons.
  media.volume=0.5
  loudness.hidden=media.volume!==0.5
  media.volume=1

  const total=()=>length(media.duration)??hint
  const spans=()=>media.readyState && !failed?spansOf(media.seekable,length(media.duration)):[]
  const now=()=>wanted??(probe==='reading'?0:media.currentTime||0)
  const say=text=>{if(status.textContent!==text) status.textContent=text}

  function paintToggle(){
    const playing=!media.paused && !media.ended
    const name=playing?'Pause':'Play'
    if(toggle.getAttribute('aria-label')===name) return
    toggle.setAttribute('aria-label',name)
    toggle.title=name
    toggle.innerHTML=glyph(name)
  }

  function paint(){
    if(disposed) return
    const reach=spans(),whole=total()
    const end=Math.max(whole??0,reach.at(-1)?.[1]??0)
    const at=Math.min(now(),end||0)
    paintToggle()
    toggle.disabled=!url || failed
    speed.disabled=volume.disabled=!url || failed
    scrub.disabled=!reach.length
    scrub.max=String(end)
    if(!scrubbing) scrub.value=String(at)
    // Only what can be sought is coloured. The rest of the track stays plain.
    const stops=reach.flatMap(([from,to])=>{
      const a=(from/end*100).toFixed(3)+'%',b=(to/end*100).toFixed(3)+'%'
      return ['var(--player-rest) '+a,'var(--player-reach) '+a,'var(--player-reach) '+b,'var(--player-rest) '+b]
    })
    scrub.style.setProperty('--player-track',stops.length?'linear-gradient(to right,'+stops.join(',')+')':'linear-gradient(var(--player-rest),var(--player-rest))')
    const text=stamp(at)+' / '+(whole===null?'–:––':stamp(whole))
    if(clock.textContent!==text) clock.textContent=text
    scrub.setAttribute('aria-valuetext',stamp(at)+(whole===null?'':' of '+stamp(whole)))
    volume.setAttribute('aria-valuetext',Math.round(media.volume*100)+'%')
    volume.value=String(media.volume)
  }

  function move(seconds){
    const reach=spans(),place=nearest(reach,seconds)
    if(place===null) return
    media.currentTime=place
    say(Math.abs(place-seconds)>0.5?'Only part of this can be reached. At '+stamp(place)+'.':'')
  }

  function seek(seconds){
    if(disposed || failed || !Number.isFinite(seconds)) return
    const target=Math.max(0,seconds)
    if(probe==='reading' || !spans().length) wanted=target
    else {wanted=null;move(target)}
    paint()
  }

  function settle(){
    if(probe==='reading' || wanted===null || !spans().length) return
    const target=wanted
    wanted=null
    move(target)
  }

  // Ends the one read to the end and goes back to where the person was.
  function finishProbe(){
    if(probe!=='reading') return
    probe='done'
    const target=wanted??0
    wanted=null
    if(spans().length) move(target)
    else {media.currentTime=0;wanted=target||null}
  }

  function startProbe(){
    if(probe!=='idle' || media.duration!==Infinity || !media.paused) return
    wanted??=media.currentTime||null
    probe='reading'
    try{media.currentTime=PAST_END}catch{probe='done'}
  }

  function fail(){
    if(!url) return
    failed=true
    probe='done'
    wanted=null
    say('This '+(kind==='video'?'video':'recording')+' can’t be played here.')
    exported.hidden=false
    paint()
  }

  function load(next){
    media.pause()
    given=next
    if(own) URL.revokeObjectURL(own)
    own=next instanceof Blob?URL.createObjectURL(next):null
    url=own??(next||null)
    probe='idle'
    failed=scrubbing=false
    wanted=null
    exported.hidden=true
    if(url){
      media.src=url
      exported.href=url
      exported.download=label
      say('')
    }else{
      media.removeAttribute('src')
      exported.removeAttribute('href')
      say('Nothing to play yet.')
    }
    const rate=Number(speed.value)
    media.load()
    media.defaultPlaybackRate=media.playbackRate=rate
  }

  function play(){
    if(disposed || failed || !url) return Promise.resolve()
    if(probe==='reading') finishProbe()
    return media.play().catch(error=>{
      // A pause or a new source may overtake a press. That is no fault.
      if(error.name!=='AbortError' && !failed) say('Playback did not start. Press play again.')
    }).then(paint)
  }
  const pause=()=>{media.pause();paint()}

  media.addEventListener('loadedmetadata',()=>{startProbe();settle();paint()})
  media.addEventListener('durationchange',()=>{if(length(media.duration)) finishProbe();settle();paint()})
  media.addEventListener('seeked',()=>{
    if(probe==='reading') finishProbe()
    else if(!disposed) onTime?.(media.currentTime)
    paint()
  })
  media.addEventListener('timeupdate',()=>{
    settle()
    if(probe!=='reading' && !disposed && media.readyState) onTime?.(media.currentTime)
    paint()
  })
  for(const name of ['progress','canplay','play','pause','ended','volumechange','emptied']) media.addEventListener(name,()=>{settle();paint()})
  // A press that came before the length was known leaves the reading for the next pause.
  media.addEventListener('pause',()=>{if(media.readyState) startProbe()})
  media.addEventListener('error',fail)

  toggle.addEventListener('click',()=>media.paused || media.ended?play():pause())
  scrub.addEventListener('input',()=>{scrubbing=true;seek(Number(scrub.value))})
  const release=()=>{
    if(!scrubbing) return
    scrubbing=false
    paint()
  }
  for(const name of ['change','pointerup','pointercancel','blur']) scrub.addEventListener(name,release)
  volume.addEventListener('input',()=>{media.volume=Number(volume.value)})
  speed.addEventListener('change',()=>{media.defaultPlaybackRate=media.playbackRate=Number(speed.value)})
  // Keys that move a caret stay in the player, so a note around it is not moved.
  element.addEventListener('keydown',event=>{
    if(!MOVES.has(event.key)) return
    event.stopPropagation()
    if(event.target!==scrub || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    const reach=spans()
    if(!reach.length) return
    const step=Math.max(1,Math.min(5,(total()??50)/10)),at=now()
    const forward=event.key==='ArrowRight' || event.key==='ArrowUp' || event.key==='PageUp'
    const size=event.key.startsWith('Page')?step*6:step
    let target=event.key==='Home'?reach[0][0]:event.key==='End'?reach.at(-1)[1]:at+(forward?size:-size)
    // A step into a gap goes on to the next part in the same direction.
    if(!reach.some(([from,to])=>target>=from && target<=to)){
      const next=forward?reach.find(([from])=>from>at):reach.findLast(([,to])=>to<at)
      if(next) target=forward?Math.max(target,next[0]):Math.min(target,next[1])
    }
    seek(Math.min(reach.at(-1)[1],Math.max(reach[0][0],target)))
  })

  load(source)
  paint()

  return {
    element,play,pause,seek,time:now,
    set({source,duration=null}){
      if(disposed) return
      hint=length(duration)
      // The same source again keeps its place, unless it failed before.
      if(source!==given || failed) load(source)
      paint()
    },
    dispose(){
      if(disposed) return
      disposed=true
      media.pause()
      media.removeAttribute('src')
      media.load()
      if(own) URL.revokeObjectURL(own)
      element.remove()
    }
  }
}

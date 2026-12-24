import {notePreview} from '/note-rich.js'

const content=document.getElementById('public-note-content')
const more=document.getElementById('public-note-more')
const status=document.getElementById('public-note-error')
let next=0,revision,loading=false,finished=false
const parts=new WeakMap()
async function mount(section,part){
  if(part.rendering || section.hasChildNodes()) return
  part.rendering=true
  try{
    if(part.text.length>48_000) section.textContent=part.text
    else await notePreview(section,part.text)
    // A diagram that shows labels only has no larger view and nothing to export.
    if(part.labels) for(const open of section.querySelectorAll('.dg-expand')) open.remove()
    section.style.removeProperty('min-block-size')
  }finally{part.rendering=false}
}
const viewport=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting,boundingClientRect} of entries){
    const part=parts.get(target)
    if(isIntersecting) void mount(target,part)
    else if(target.hasChildNodes() && !part.rendering && !target.contains(document.activeElement) &&
       !(getSelection()?.rangeCount && !getSelection().isCollapsed && getSelection().getRangeAt(0).intersectsNode(target))){
      target.style.setProperty('min-block-size',Math.ceil(boundingClientRect.height)+'px')
      target.replaceChildren()
    }
  }
},{rootMargin:'1100px 0px'})
const observer=new IntersectionObserver(entries=>{
  if(entries.some(entry=>entry.isIntersecting)) void load()
},{rootMargin:'400px 0px'})
async function load(){
  if(finished || loading) return
  loading=true
  more.disabled=true
  status.textContent=''
  content.setAttribute('aria-busy','true')
  try{
    const res=await fetch(location.pathname+'/part/'+(revision?revision+'/':'')+next,{cache:'no-store',credentials:'omit'})
    if(!res.ok) throw Error(res.status===404?'This shared note is unavailable.':res.status===409?'This note was updated. Reload to view the latest version.':'Couldn’t load the note. Try again.')
    const {text,revision:loaded,next:remaining,labels}=await res.json()
    revision=loaded
    const section=document.createElement('section')
    section.className='nl-read'
    const part={text,labels}
    parts.set(section,part)
    await mount(section,part)
    if(!next) content.replaceChildren()
    content.append(section)
    viewport.observe(section)
    next++
    finished=!remaining
    more.textContent='Load more'
    more.hidden=finished
    if(!finished){
      observer.unobserve(more)
      observer.observe(more)
    }else observer.disconnect()
  }catch(error){
    observer.disconnect()
    content.querySelector('.luma-skeleton')?.remove()
    status.textContent=error.message
    more.textContent='Try again'
    more.hidden=false
  }finally{
    loading=more.disabled=false
    content.setAttribute('aria-busy','false')
  }
}
more.onclick=load
void load()

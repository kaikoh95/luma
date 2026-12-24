// The list and the search field in a real browser. Every request is answered here from the two files,
// and all data is synthetic.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright'

const LINES={
  bound:'20,000 items of unequal height: mounted rows never pass those in view + 2 * overscan + 2, and the first request asks for one page',
  anchor:'scroll, a page that comes, a row that grows above the view and a removal keep the row at the top of the view within 1 px',
  keyboard:'focus and selection hold as rows leave and come back. Arrow, Home, End and Page keys reach rows that were not mounted. aria-posinset is right',
  restore:'restore(place()) after dispose brings back key, offset, focus and query',
  typing:'fast typing makes one search after the pause, a slow first answer is dropped, and none starts during an IME composition',
  clear:'the clear button is there only with text, empties at once by pointer and by Escape, and focus stays',
  remove:'remove(key) leaves no row and no held copy',
  current:'the row that the product marks with aria-current stays mounted out of view and goes after the mark is taken away, and with two marked rows only the first stays',
  lastOfPage:'restore brings back a place whose top row is the last of its page, for every row of three pages',
  parked:'a list that was out of the document for some frames and whose page answers at once keeps its place on restore, append and refresh',
  gone:'refresh after the top row of the view was deleted elsewhere keeps the place at the row below it, and loads until that row is there',
  rejects:'a search that rejects leaves no unhandled rejection and shows nothing for that query',
  deep:'a refresh below page 20 keeps the place: at item-1200 with pages of 50 the key and the offset are the same before and after, and no row was deleted',
  again:'a refresh holds the focused and the marked row again where they were held before it',
  above:'60 new rows above a person on page 25: the place, the focused and the marked row are the same after a refresh',
  jumped:'a row below that moves to the top is no sign that the top row is gone: the place stays, also where the top row was the last row of its page',
  deleted:'a focused or a marked row that was deleted ends the search once a row that stood below it is there again',
  two:'two rows that move to the top, one from above and one from below, are no sign that a row is gone: the place, the focused and the marked row stay'
}
const origin='http://list.test',types={js:'text/javascript',css:'text/css'}
const browser=await chromium.launch()
try{
  const page=await browser.newPage({viewport:{width:420,height:700},reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',async route=>{
    const name=new URL(route.request().url()).pathname.slice(1)
    if(!name) return route.fulfill({contentType:'text/html',
      body:'<!doctype html><div id=field></div><div id=host style="height:400px"></div><button id=outside>Outside</button>'})
    if(!['list-window.js','search-field.js','list-window.css'].includes(name)) return route.abort()
    return route.fulfill({contentType:types[name.split('.').pop()],body:await readFile('web/'+name,'utf8')})
  })
  await page.goto(origin+'/')
  await page.evaluate(async()=>{
    const {createList}=await import('/list-window.js')
    const {searchField}=await import('/search-field.js')
    const all=Array.from({length:20000},(_,i)=>({id:'item-'+i,title:'Item '+i,height:24+(i*37)%70}))
    const host=document.querySelector('#host')
    const world=window.world={all,requests:[],gate:null,most:0}
    world.page=async({cursor,query,signal})=>{
      world.requests.push({cursor,query,signal})
      if(world.gate) await world.gate
      const source=world.source||all
      const found=query?source.filter(item=>item.title.toLowerCase().includes(query.toLowerCase())):source
      const from=cursor||0,to=from+50
      return {items:found.slice(from,to),next:to<found.length?to:null}
    }
    world.make=(height=40)=>window.list=createList(host,{label:'Items',page:world.page,key:item=>item.id,height,overscan:4,
      empty:'Nothing here',row:item=>{
        const node=document.createElement('div')
        node.style.height=item.height+'px'
        node.textContent=item.title
        return node
      }})
    world.scroller=()=>host.querySelector('.luma-list')
    world.rows=()=>[...host.querySelectorAll('[role=listitem]')]
    // The first row that shows, and how far its top is above the view.
    world.top=()=>{
      const edge=world.scroller().getBoundingClientRect().top
      const row=world.rows().find(node=>node.getBoundingClientRect().bottom>edge+.5)
      return {key:row.dataset.key,offset:edge-row.getBoundingClientRect().top}
    }
    world.inView=()=>{
      const box=world.scroller().getBoundingClientRect()
      return world.rows().filter(node=>{
        const row=node.getBoundingClientRect()
        return row.bottom>box.top+.5 && row.top<box.bottom-.5
      }).length
    }
    // A clock that only the test moves.
    const waits=world.waits=[]
    const clock={now:()=>0,sleep:ms=>new Promise(done=>waits.push({ms,done}))}
    world.tick=()=>{for(const wait of waits.splice(0)) wait.done()}
    world.searches=[];world.shown=[]
    window.field=searchField({label:'Find',clock,search:(query,signal)=>{
      const answer=Promise.withResolvers()
      world.searches.push({query,signal,answer})
      return answer.promise
    },show:(value,query)=>world.shown.push([value,query])})
    document.querySelector('#field').append(field.element)
    world.make()
  })
  const frames=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  const rows=page.locator('#host [role=listitem]')
  const scrollTo=async top=>{
    await page.evaluate(top=>{world.scroller().scrollTop=top},top)
    await frames()
  }
  const bounded=async()=>{
    const [mounted,inView]=await page.evaluate(()=>[world.rows().length,world.inView()])
    assert(mounted<=inView+2*4+2,LINES.bound+': '+mounted+' mounted, '+inView+' in view')
  }
  const sameTop=async(before,message)=>{
    const after=await page.evaluate(()=>world.top())
    assert.equal(after.key,before.key,message)
    assert(Math.abs(after.offset-before.offset)<=1,message+': '+before.offset+' then '+after.offset)
  }

  await rows.first().waitFor()
  assert.equal(await page.evaluate(()=>world.requests.length),1,LINES.bound)
  assert.equal(await page.locator('link[href="/list-window.css"]').count(),1)
  assert.equal(await page.getByRole('list',{name:'Items'}).count(),1)
  assert.equal(await rows.first().getAttribute('aria-setsize'),'-1')
  await bounded()

  // Scroll down, so that pages come, and keep the bound all the way.
  for(let i=0;i<12;i++){
    await page.evaluate(()=>{world.scroller().scrollTop+=900})
    await frames()
    await bounded()
  }
  assert(await page.evaluate(()=>world.requests.length)>1,LINES.bound)

  // A page that comes.
  await scrollTo(700)
  let top=await page.evaluate(()=>world.top())
  await page.evaluate(()=>list.append())
  await frames()
  await sameTop(top,LINES.anchor)
  // A row that grows above the view: one of the overscan.
  await page.evaluate(()=>{
    const first=world.rows()[0]
    first.firstElementChild.style.height='300px'
  })
  await frames()
  await sameTop(top,LINES.anchor)
  // Rows above go, one mounted and one not.
  await page.evaluate(()=>{
    list.remove(world.rows()[1].dataset.key)
    list.remove('item-0')
  })
  await frames()
  await sameTop(top,LINES.anchor)
  // Scrolling moves by what was scrolled, though rows above are measured on the way.
  await scrollTo(1500)
  top=await page.evaluate(()=>world.top())
  const before=await page.evaluate(()=>world.rows().find(node=>node.dataset.key===world.top().key).getBoundingClientRect().top)
  await page.evaluate(()=>{world.scroller().scrollTop-=60})
  await frames()
  const moved=await page.evaluate(key=>world.rows().find(node=>node.dataset.key===key).getBoundingClientRect().top,top.key)
  assert(Math.abs(moved-before-60)<=1,LINES.anchor+': moved '+(moved-before))

  // Keyboard and focus.
  await page.evaluate(()=>{list.dispose();world.make()})
  await rows.first().waitFor()
  const focused=()=>page.evaluate(()=>{
    const row=document.activeElement.closest('[role=listitem]')
    if(!row) return null
    const box=row.getBoundingClientRect(),view=world.scroller().getBoundingClientRect()
    return {key:row.dataset.key,position:+row.getAttribute('aria-posinset'),
      seen:box.top>=view.top-1 && box.bottom<=view.bottom+1}
  })
  const press=async(key,index)=>{
    await page.keyboard.press(key)
    await page.waitForFunction(id=>document.activeElement.dataset.key===id,'item-'+index)
    await frames()
    assert.deepEqual(await focused(),{key:'item-'+index,position:index+1,seen:true},LINES.keyboard+': '+key)
    await bounded()
  }
  assert.equal(await page.locator('#host [role=listitem][tabindex="0"]').count(),1,LINES.keyboard)
  await page.locator('#host [role=listitem]').first().focus()
  await press('ArrowDown',1)
  await press('ArrowDown',2)
  await press('ArrowUp',1)
  const size=await page.evaluate(()=>world.inView())
  await page.keyboard.press('PageDown')
  await frames()
  const paged=await focused()
  assert(paged.position>2 && paged.position<=2+size && paged.seen,LINES.keyboard+': PageDown')
  await page.keyboard.press('PageUp')
  await frames()
  const up=await focused()
  assert(up.position<paged.position && up.seen,LINES.keyboard+': PageUp')
  await press('Home',0)
  await press('ArrowDown',1)
  await press('End',49)
  await press('Home',0)
  // The focused row stays while it is out of view, and keeps focus when it comes back.
  await press('ArrowDown',1)
  await page.evaluate(()=>{window.held=document.activeElement})
  await scrollTo(1400)
  assert(await page.evaluate(()=>held.isConnected && document.activeElement===held),LINES.keyboard)
  await bounded()
  assert(await page.evaluate(()=>{
    const order=world.rows().map(node=>+node.getAttribute('aria-posinset'))
    return order.every((n,i)=>!i||n>order[i-1])
  }),LINES.keyboard+': reading order')
  await scrollTo(0)
  assert(await page.evaluate(()=>document.activeElement===held),LINES.keyboard)
  // A focused row that goes hands the focus to its neighbour.
  await page.evaluate(()=>list.remove('item-1'))
  assert.equal((await focused()).key,'item-2',LINES.remove)

  // The product's own mark, on the element of row(item) or inside it.
  await page.evaluate(()=>{list.dispose();world.make()})
  await rows.first().waitFor()
  const mark=(index,value,inside)=>page.evaluate(([index,value,inside])=>{
    let node=document.querySelector('#host [data-key="item-'+index+'"]').firstElementChild
    if(inside) node=node.appendChild(document.createElement('span'))
    if(value===null) node.removeAttribute('aria-current')
    else node.setAttribute('aria-current',value)
  },[index,value,inside])
  const here=index=>page.locator('#host [data-key="item-'+index+'"]').count()
  await mark(1,'false')
  await mark(2,'true')
  await mark(3,'page',true)
  await scrollTo(1400)
  assert.deepEqual([await here(1),await here(2),await here(3)],[0,1,0],LINES.current)
  await bounded()
  assert.equal(await page.locator('#host [data-key="item-2"]').getAttribute('aria-posinset'),'3',LINES.current)
  await page.evaluate(()=>document.querySelector('#host [data-key="item-2"] [aria-current]').removeAttribute('aria-current'))
  await scrollTo(1500)
  assert.equal(await here(2),0,LINES.current)

  // Every page is loaded: the size of the set is known.
  await page.evaluate(()=>list.search('Item 1999'))
  await frames()
  assert.equal(await rows.first().getAttribute('aria-setsize'),'11',LINES.keyboard)
  // A search asks page and finds what was never loaded.
  await page.evaluate(()=>list.search('Item 19321'))
  assert.deepEqual(await rows.allTextContents(),['Item 19321'],'a match outside the loaded rows is found')
  await page.evaluate(()=>list.search('no such thing'))
  assert.equal(await rows.count(),0)
  assert(await page.getByText('Nothing here').isVisible())

  // A slow first answer of the list is dropped and its request is cancelled.
  await page.evaluate(async()=>{
    const gate=Promise.withResolvers()
    world.gate=gate.promise
    world.requests.length=0
    const slow=list.search('Item 5')
    world.gate=null
    await list.search('Item 6')
    gate.resolve()
    await slow
  })
  assert.equal(await rows.first().textContent(),'Item 6',LINES.typing)
  assert(await page.evaluate(()=>world.requests[0].signal.aborted),LINES.typing)

  // remove takes the row and the held copy.
  await page.evaluate(()=>list.search(''))
  await page.evaluate(()=>list.remove('item-3'))
  assert.equal(await page.locator('#host [data-key="item-3"]').count(),0,LINES.remove)
  await scrollTo(3000)
  await scrollTo(0)
  assert.equal(await page.locator('#host [data-key="item-3"]').count(),0,LINES.remove)

  // A removal while a page is on its way does not bring the row back.
  await page.evaluate(async()=>{
    const gate=Promise.withResolvers()
    world.gate=gate.promise
    const again=list.refresh()
    list.remove('item-4')
    world.gate=null
    gate.resolve()
    await again
  })
  assert.equal(await page.locator('#host [data-key="item-4"]').count(),0,LINES.remove)

  // Refresh keeps rows by key.
  await scrollTo(900)
  top=await page.evaluate(()=>world.top())
  await page.evaluate(async()=>{
    window.held=world.rows()[6]
    await list.refresh()
  })
  await frames()
  assert(await page.evaluate(()=>held.isConnected))
  await sameTop(top,LINES.anchor)

  // Reopening: key, offset, focus and query come back.
  await page.evaluate(()=>list.search('Item 1'))
  await scrollTo(2600)
  await page.evaluate(()=>list.focus(world.top().key))
  await scrollTo(2613)
  const place=await page.evaluate(()=>list.place())
  assert.equal(place.query,'Item 1')
  assert.equal(place.focus!==null,true,LINES.restore)
  await page.evaluate(()=>{list.dispose()})
  assert.equal(await page.locator('#host > *').count(),0)
  await page.evaluate(async place=>{world.make();await list.restore(place)},place)
  await frames()
  const back=await page.evaluate(()=>list.place())
  assert.deepEqual([back.key,back.focus,back.query],[place.key,place.focus,place.query],LINES.restore)
  assert(Math.abs(back.offset-place.offset)<=1,LINES.restore)
  await sameTop({key:place.key,offset:place.offset},LINES.restore)

  // Every row of three pages, with a first guess near the rows and one far too tall.
  for(const guess of [40,200]){
    const wrong=await page.evaluate(async guess=>{
      list.dispose()
      world.make(guess)
      const wrong=[]
      for(let i=0;i<150;i++){
        await list.restore({key:'item-'+i,offset:5,focus:null,query:''})
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
        const at=list.place(),top=world.top()
        if(at.key!=='item-'+i || top.key!==at.key || Math.abs(at.offset-5)>1 || Math.abs(top.offset-5)>1)
          wrong.push(i+'>'+at.key+'+'+Math.round(at.offset))
      }
      return wrong
    },guess)
    assert.deepEqual(wrong,[],LINES.lastOfPage+', guess '+guess)
  }

  // Parked: out of the document for some frames, put back, and called before the next frame.
  for(const call of ['restore','append','refresh']){
    await page.evaluate(async()=>{
      list.dispose()
      world.make()
      await list.restore({key:'item-49',offset:30,focus:null,query:''})
    })
    await frames()
    const before=await page.evaluate(()=>world.top())
    assert.equal(before.key,'item-49',LINES.parked)
    await page.evaluate(async call=>{
      const host=document.querySelector('#host'),after=host.nextSibling
      const frame=()=>new Promise(done=>requestAnimationFrame(done))
      const kept=list.place()
      host.remove()
      await frame();await frame();await frame()
      document.body.insertBefore(host,after)
      await (call==='restore'?list.restore(kept):list[call]())
    },call)
    await frames()
    await sameTop(before,LINES.parked+': '+call)
  }

  // The top row was deleted elsewhere, and so many rows came in above that the next one is on a later page.
  await page.evaluate(async()=>{
    list.dispose()
    world.make()
    await list.restore({key:'item-49',offset:30,focus:null,query:''})
  })
  await frames()
  await page.evaluate(async()=>{
    const added=Array.from({length:30},(_,i)=>({id:'new-'+i,title:'New '+i,height:40}))
    world.source=[...added,...world.all.filter(item=>item.id!=='item-49')]
    await list.refresh()
  })
  await frames()
  await sameTop({key:'item-50',offset:0},LINES.gone)
  await page.evaluate(()=>{world.source=null})

  // Below page 20: reached by the pages a person scrolls through, not by restore.
  await page.evaluate(async()=>{
    list.dispose()
    world.make()
    await list.restore({key:'item-990',offset:0,focus:null,query:''})
    for(let i=0;i<6;i++) await list.append()
    list.focus('item-1200')
    document.activeElement.blur()
  })
  await page.evaluate(()=>{
    const row=world.rows().find(node=>node.dataset.key==='item-1200')
    world.scroller().scrollTop+=row.getBoundingClientRect().top-world.scroller().getBoundingClientRect().top+7
  })
  await frames()
  const deep=await page.evaluate(()=>list.place())
  assert.equal(deep.key,'item-1200',LINES.deep)
  await page.evaluate(()=>list.refresh())
  await frames()
  assert.deepEqual(await page.evaluate(()=>list.place()),deep,LINES.deep)
  await sameTop({key:'item-1200',offset:deep.offset},LINES.deep)

  // A focused row and a marked row far below the view.
  for(const [kind,index] of [['focused',280],['marked',320]]){
    await page.evaluate(async([kind,index])=>{
      list.dispose()
      world.make()
      await list.restore({key:'item-'+index,offset:0,focus:null,query:''})
      const row=world.rows().find(node=>node.dataset.key==='item-'+index)
      if(kind==='focused') row.focus()
      else row.firstElementChild.setAttribute('aria-current','true')
    },[kind,index])
    await scrollTo(0)
    const there=()=>page.evaluate(([kind,index])=>{
      const row=world.rows().find(node=>node.dataset.key==='item-'+index)
      return !!row && (kind==='focused'?document.activeElement===row:!!row.querySelector('[aria-current]'))
    },[kind,index])
    assert(await there(),LINES.again+': '+kind+' before')
    await page.evaluate(()=>list.refresh())
    await frames()
    assert(await there(),LINES.again+': '+kind)
    await bounded()
  }

  // Rows that come in above, a row that jumps to the top, and a focused or marked row that was deleted.
  const held=pages=>page.evaluate(async pages=>{
    list.dispose()
    world.make()
    await list.restore({key:null,offset:0,focus:null,query:''})
    for(let i=1;i<pages;i++) await list.append()
  },pages)
  const atTop=async id=>{
    await page.evaluate(id=>{list.focus(id);document.activeElement.blur()},id)
    await page.evaluate(id=>{
      const row=world.rows().find(node=>node.dataset.key===id)
      world.scroller().scrollTop+=row.getBoundingClientRect().top-world.scroller().getBoundingClientRect().top+7
    },id)
    await frames()
    assert.equal((await page.evaluate(()=>list.place())).key,id)
  }
  const refreshed=async()=>{
    const pages=await page.evaluate(async()=>{
      const before=world.requests.length
      await list.refresh()
      return world.requests.length-before
    })
    await frames()
    await page.evaluate(()=>{world.source=null})
    return pages
  }
  const marked=id=>page.evaluate(id=>!!world.rows().find(node=>node.dataset.key===id)?.querySelector('[aria-current]'),id)

  await held(25)
  await atTop('item-1200')
  // Both rows are far below the view, and the place stays at item-1200.
  const scrolledTo=await page.evaluate(()=>world.scroller().scrollTop)
  await page.evaluate(()=>{
    list.focus('item-1245')
    document.activeElement.firstElementChild.setAttribute('aria-current','true')
    list.focus('item-1230')
  })
  await scrollTo(scrolledTo)
  const far=await page.evaluate(()=>list.place())
  assert.equal(far.focus,'item-1230',LINES.above)
  await page.evaluate(()=>{
    world.source=[...Array.from({length:60},(_,i)=>({id:'new-'+i,title:'New '+i,height:40})),...world.all]
  })
  assert.equal(await refreshed(),27,LINES.above)
  assert.deepEqual(await page.evaluate(()=>list.place()),far,LINES.above)
  assert(await marked('item-1245'),LINES.above)

  await held(8)
  await atTop('item-249')
  const last=await page.evaluate(()=>list.place())
  await page.evaluate(()=>{
    world.source=[world.all[250],...world.all.slice(0,250),...world.all.slice(251)]
  })
  assert.equal(await refreshed(),6,LINES.jumped)
  assert.deepEqual(await page.evaluate(()=>list.place()),last,LINES.jumped)

  for(const [kind,index] of [['focused',120],['marked',130]]){
    await held(8)
    await page.evaluate(([kind,id])=>{
      list.focus(id)
      if(kind==='marked'){
        document.activeElement.firstElementChild.setAttribute('aria-current','true')
        document.activeElement.blur()
      }
    },[kind,'item-'+index])
    await scrollTo(0)
    await page.evaluate(index=>{world.source=world.all.filter((_,i)=>i!==index)},index)
    assert.equal(await refreshed(),3,LINES.deleted+': '+kind)
    assert.equal((await page.evaluate(()=>list.place())).key,'item-0',LINES.deleted)
  }

  // Two rows with news since the last refresh, in either order, and a top row that is the last of its page or not.
  for(const [first,second] of [[100,300],[300,100]]){
    const move=()=>page.evaluate(([first,second])=>{
      world.source=[world.all[first],world.all[second],...world.all.filter((_,i)=>i!==first && i!==second)]
    },[first,second])
    for(const index of [230,249]){
      const line=LINES.two+': item-'+index+', item-'+first+' first'
      await held(8)
      await atTop('item-'+index)
      const stays=await page.evaluate(()=>list.place())
      await move()
      await refreshed()
      assert.deepEqual(await page.evaluate(()=>list.place()),stays,line)

      await held(8)
      await page.evaluate(([focus,mark])=>{
        list.focus(mark)
        document.activeElement.firstElementChild.setAttribute('aria-current','true')
        list.focus(focus)
      },['item-'+index,'item-'+(index-5)])
      await scrollTo(0)
      await move()
      await refreshed()
      assert.equal((await page.evaluate(()=>list.place())).focus,'item-'+index,line)
      assert(await marked('item-'+(index-5)),line)
    }
  }
  // A deleted top row still ends the search on the page where it stood.
  await held(8)
  await atTop('item-230')
  await page.evaluate(()=>{world.source=world.all.filter((_,i)=>i!==230)})
  assert.equal(await refreshed(),5,LINES.deleted+': the top row')
  assert.equal((await page.evaluate(()=>list.place())).key,'item-231',LINES.deleted)

  // The field.
  const input=page.getByRole('searchbox',{name:'Find'}),clear=page.getByRole('button',{name:'Clear search'})
  const asked=()=>page.evaluate(()=>world.searches.map(search=>search.query))
  const tick=()=>page.evaluate(async()=>{world.tick();await 0;await 0})
  assert.equal(await input.getAttribute('type'),'text')
  assert.equal(await clear.count(),0,LINES.clear)
  await input.pressSequentially('abc')
  assert.equal(await clear.count(),1,LINES.clear)
  assert.deepEqual(await asked(),[],LINES.typing)
  assert.equal(await page.evaluate(()=>world.waits.at(-1).ms),250)
  await tick()
  assert.deepEqual(await asked(),['abc'],LINES.typing)
  await input.pressSequentially('d')
  await tick()
  await page.evaluate(async()=>{
    world.searches[1].answer.resolve('second')
    world.searches[0].answer.resolve('first')
  })
  assert.deepEqual(await page.evaluate(()=>world.shown),[['second','abcd']],LINES.typing)
  assert(await page.evaluate(()=>world.searches[0].signal.aborted),LINES.typing)

  const ime=await page.context().newCDPSession(page)
  await input.fill('')
  await tick()
  await page.evaluate(()=>{world.searches.length=0})
  await input.pressSequentially('x')
  await ime.send('Input.imeSetComposition',{text:'に',selectionStart:1,selectionEnd:1})
  await tick()
  await ime.send('Input.imeSetComposition',{text:'にほ',selectionStart:2,selectionEnd:2})
  await tick()
  assert.deepEqual(await asked(),[],LINES.typing)
  await ime.send('Input.insertText',{text:'日本'})
  await tick()
  assert.deepEqual(await asked(),['x日本'],LINES.typing)

  for(const way of ['pointer','Escape']){
    await input.fill('abc')
    await page.evaluate(()=>{world.searches.length=0})
    if(way==='pointer') await clear.click()
    else await input.press('Escape')
    assert.equal(await input.inputValue(),'',LINES.clear+': '+way)
    assert.deepEqual(await asked(),[''],LINES.clear+': '+way)
    assert.equal(await clear.count(),0,LINES.clear)
    assert(await input.evaluate(node=>node===document.activeElement),LINES.clear+': '+way)
    await tick()
    assert.deepEqual(await asked(),[''],LINES.clear)
  }
  await input.fill('')
  await tick()
  await page.evaluate(()=>{world.searches.length=0;world.shown.length=0})
  await input.pressSequentially('no')
  await tick()
  await page.evaluate(()=>world.searches[0].answer.reject(new Error('refused')))
  await frames()
  assert.deepEqual([errors,await page.evaluate(()=>world.shown)],[[],[]],LINES.rejects)

  assert.equal(await page.locator('link[href="/list-window.css"]').count(),1)
  await page.evaluate(()=>field.dispose())
  assert.equal(await input.count(),0)
  assert.deepEqual(errors,[])
  console.log('list-window-ui: passed')
}finally{
  await browser.close()
}

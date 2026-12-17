import {screenPointer} from './screen-pointer.js'
// One isolated, foreground helper per reviewed grant. The only capture/input
// path is a nonpersistent XDG RemoteDesktop session on the local Wayland seat.
import {spawn,spawnSync} from 'node:child_process'
import {Problem,requireThat} from './core.js'
import {watchScreenHelper} from './screen-interruption.js'

const python='/usr/bin/python3'
const stopped='Linux screen sharing ended. Check the desktop, unlock it and focus a regular window before requesting again.'
const refused='Accept one display, pointer and keyboard in the Linux sharing dialog. Check the desktop requirements if it doesn’t open.'
const point=n=>Number.isFinite(n) && n>=0 && n<=1
function command(c){
  const {op,x,y,dy,key,text}=c||{}
  if(op==='frame') return {op}
  const pointer=screenPointer(c)
  if(pointer) return pointer
  if(op==='scroll' && point(x) && point(y) && Number.isInteger(dy) && dy && Math.abs(dy)<=1200) return {op,x,y,dy}
  if(op==='key' && ['return','escape','tab','backspace','left','right','up','down'].includes(key)) return {op,key}
  if(op==='type' && typeof text==='string' && text && text.length<=500 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return {op,text}
  throw new Problem(400,'Choose a single supported screen action.')
}

// Do not inherit credentials, display forwarding, plugin paths or Python
// startup hooks. Probing may query portal capabilities but never opens a
// session, displays an approval prompt or reads screen data.
export function linuxScreen({platform=process.platform,uid=process.getuid?.(),env=process.env,
  probe=spawnSync,start=spawn}={}){
  if(platform!=='linux' || !(uid>0) || env.XDG_SESSION_TYPE!=='wayland' ||
    !/^wayland-\d+$/.test(env.WAYLAND_DISPLAY||'') || env.XDG_RUNTIME_DIR!=='/run/user/'+uid ||
    env.DBUS_SESSION_BUS_ADDRESS!=='unix:path='+env.XDG_RUNTIME_DIR+'/bus' ||
    env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return null
  const args=['-I','-B','-c',helper]
  const options={env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',GDK_BACKEND:'wayland',GSETTINGS_BACKEND:'memory',
    WAYLAND_DISPLAY:env.WAYLAND_DISPLAY,XDG_SESSION_TYPE:'wayland',XDG_RUNTIME_DIR:env.XDG_RUNTIME_DIR,
    DBUS_SESSION_BUS_ADDRESS:env.DBUS_SESSION_BUS_ADDRESS}}
  try{
    if(probe(python,[...args,'probe'],{...options,timeout:3000,killSignal:'SIGKILL',stdio:'ignore'}).status!==0) return null
  }catch{return null}

  let current
  function stop(s,notify=false,issue){
    if(!s || current!==s) return
    current=undefined
    s.signal.removeEventListener('abort',s.abort)
    clearTimeout(s.expiry)
    clearTimeout(s.pending?.timer)
    s.pending?.reject(issue||new Problem(409,s.ready?stopped:refused))
    s.pending=undefined
    s.buffer=''
    // Closing both the D-Bus connection and PipeWire fd revokes the grant
    // even if the helper was stuck in a native call.
    s.child.kill('SIGKILL')
    if(notify && s.ready) adapter.onStop?.(issue?.screenReason)
  }
  function send(s,data,timeout){
    requireThat(!s.pending && !s.child.stdout.readableEnded,409,'Wait for the current Linux screen update.')
    return new Promise((resolve,reject)=>{
      s.pending={resolve,reject,op:data.op,timer:setTimeout(()=>stop(s,true),timeout)}
      try{s.child.stdin.write(JSON.stringify(data)+'\n')}
      catch{stop(s,true)}
    })
  }
  function receive(s,chunk){
    if(current!==s) return
    if(!s.pending || (s.buffer+=chunk).length>540100) return stop(s,true)
    if(!s.buffer.endsWith('\n')) return
    let data
    try{data=JSON.parse(s.buffer)}catch{return stop(s,true)}
    s.buffer=''
    if(data?.ok!==true || Date.now()>=s.until) return stop(s,true)
    const reply={ok:true}
    if(s.pending.op==='frame'){
      const prefix='data:image/jpeg;base64,'
      const image=data.image
      if(typeof image!=='string' || image.length>prefix.length+528000 || !image.startsWith(prefix+'/9j/') ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(image.slice(prefix.length))) return stop(s,true)
      reply.image=image
      s.frame=Date.now()
    }
    if(s.pending.op==='begin') s.ready=true
    clearTimeout(s.expiry)
    s.until=Date.now()+15000
    s.expiry=setTimeout(()=>stop(s,true),15000)
    clearTimeout(s.pending.timer)
    s.pending.resolve(reply)
    s.pending=undefined
  }
  async function adapter(input,args,signal){
    const s=current
    requireThat(s?.ready && signal===s.signal && !signal.aborted && s.until>Date.now() &&
      args?.length===1 && args[0]==='--assist',409,stopped)
    const data=command(input)
    requireThat(data.op==='frame' || Date.now()-s.frame<6000,409,'Wait for a fresh frame before sending input.')
    return send(s,data,data.op==='type'?12000:4500)
  }
  adapter.namedButtons=false
  adapter.end=()=>stop(current)
  adapter.begin=async({name,account,agent,until},signal)=>{
    const remaining=until-Date.now()
    requireThat(!current && signal && !signal.aborted && Number.isSafeInteger(until) && remaining>0 &&
      remaining<=300000 && [name,account].every(v=>typeof v==='string' && v.trim() && !/[\p{C}]/u.test(v)),409,refused)
    let child
    try{child=start(python,args,{...options,stdio:['pipe','pipe','ignore']})}
    catch{throw new Problem(409,refused)}
    const s=current={child,signal,until,ready:false,buffer:'',abort:()=>stop(s)}
    const exit=()=>stop(s,true)
    signal.addEventListener('abort',s.abort,{once:true})
    s.expiry=setTimeout(exit,remaining)
    watchScreenHelper(child,issue=>stop(s,true,issue))
    child.once('error',exit)
    child.stdin.on('error',exit)
    child.stdout.on('error',exit)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>receive(s,chunk))
    return send(s,{op:'begin',name:name.slice(0,96).toWellFormed(),account:account.slice(0,96).toWellFormed(),
      agent:agent===true,until},55000)
  }
  return adapter
}

const helper=String.raw`
import os, sys, time, json, base64, secrets

portal='org.freedesktop.portal.Desktop'
root='/org/freedesktop/portal/desktop'
rd='org.freedesktop.portal.RemoteDesktop'
cast='org.freedesktop.portal.ScreenCast'
login='org.freedesktop.login1'
props='org.freedesktop.DBus.Properties'
keys={'return':0xff0d,'escape':0xff1b,'tab':0xff09,'backspace':0xff08,
      'left':0xff51,'up':0xff52,'right':0xff53,'down':0xff54}

def stop(*unused):
    # Portal sessions belong to their bus connection. Exit also releases the
    # stream on lock, screen change, helper errors and loss of the hub pipe.
    os._exit(1)

# Exit reasons have a fixed mapping in screen-interruption.js. Never send
# stack traces or details about an application or the local seat.
def display_lost(*unused): os._exit(82)
def capture_lost(*unused): os._exit(83)

def check(ok):
    if not ok: stop()

def call(bus,service,path,interface,method,sig,*args):
    return bus.call_sync(service,path,interface,method,V(sig,args),None,
                         Gio.DBusCallFlags.NONE,700,None).unpack()

def local_user(info,uid):
    return (uid>0 and info.get('User',[None])[0]==uid and info.get('Class')=='user'
        and info.get('Type')=='wayland' and info.get('State')=='active'
        and info.get('Active') is True and info.get('Remote') is False
        and info.get('LockedHint') is False and bool(info.get('Seat',[''])[0]))

def unlocked():
    info,=call(system,login,seat,props,'GetAll','(s)',login+'.Session')
    if not local_user(info,os.getuid()): os._exit(81)

def request(interface,method,sig,*args,**options):
    # Subscribe before making the call, including fast cancellation replies.
    token='luma'+secrets.token_hex(12)
    path=root+'/request/'+sender+'/'+token
    loop=GLib.MainLoop()
    result=[]
    def reply(connection,source,object_path,iface,member,params,*unused):
        result.extend(params.unpack())
        loop.quit()
    sub=bus.signal_subscribe(portal,'org.freedesktop.portal.Request','Response',path,
                             None,Gio.DBusSignalFlags.NONE,reply)
    options['handle_token']=V('s',token)
    handle,=call(bus,portal,root,interface,method,sig,*args,options)
    check(handle==path)
    if not result: loop.run()
    bus.signal_unsubscribe(sub)
    check(len(result)==2 and result[0]==0)
    return result[1]

def grant(result):
    if result.get('devices')!=3 or len(result.get('streams',[]))!=1: return
    node,info=result['streams'][0]
    size=info.get('logical_size',info.get('size',()))
    if not (0<node<2**32 and info.get('source_type')==1 and len(size)==2
            and all(type(n)==int and 1<=n<=32768 for n in size)): return
    return node,tuple(size)

def monitor():
    if not display or display.get_n_monitors()!=1: display_lost()
    output=display.get_monitor(0)
    if not output: display_lost()
    geom=output.get_geometry()
    if geom.width<=0 or geom.height<=0: display_lost()
    return geom.width,geom.height

def arrived(sink):
    global frame_at
    frame_at=time.monotonic()
    return Gst.FlowReturn.OK

def guard():
    unlocked()
    now=time.monotonic()
    check(now<deadline)
    if monitor()!=size: display_lost()
    if not frame_at or now-frame_at>=6: capture_lost()
    check(panel.get_mapped())

def focused():
    # Metadata and states only. Reject dialogs, unknown focus and secure
    # roles. No field name, contents, selected text or clipboard API.
    R,S=Atspi.Role,Atspi.StateType
    def children(node):
        count=node.get_child_count()
        check(0<=count<=512)
        return [node.get_child_at_index(i) for i in range(count)]
    active=[w for app in children(Atspi.get_desktop(0)) for w in children(app)
            if w.get_state_set().contains(S.ACTIVE)]
    check(len(active)==1 and active[0].get_role()==R.FRAME)
    pending=active[:]
    hits=[]
    seen=0
    while pending:
        node=pending.pop()
        seen+=1
        check(seen<=1024 and len(pending)<=1024)
        state=node.get_state_set()
        check(not state.contains(S.DEFUNCT))
        if state.contains(S.FOCUSED):
            check(node.get_role() not in (R.PASSWORD_TEXT,R.TERMINAL,R.UNKNOWN,R.INVALID,
                  R.DIALOG,R.ALERT,R.FRAME,R.APPLICATION))
            hits.append(node)
        pending.extend(children(node))
    check(len(hits)==1)
    return hits[0]

def emit(**values):
    print(json.dumps(dict(ok=True,**values),separators=(',',':')),flush=True)

def event(method,sig,*values,finish=False):
    opts={'finish':V('b',True)} if finish else {}
    call(bus,portal,root,rd,'Notify'+method,'(oa{sv}'+sig+')',session,opts,*values)

def pointer(cmd):
    x,y=cmd['x'],cmd['y']
    check(0<=x<=1 and 0<=y<=1)
    event('PointerMotionAbsolute','udd',node,x*(size[0]-1),y*(size[1]-1))
    op=cmd['op']
    if op=='move':
        return
    if op in ('click','rightClick','doubleClick','drag'):
        button=0x111 if op=='rightClick' else 0x110
        for _ in range(2 if op=='doubleClick' else 1):
            event('PointerButton','iu',button,1)
            try:
                if op=='drag':
                    endX,endY=cmd['endX'],cmd['endY']
                    check(0<=endX<=1 and 0<=endY<=1)
                    event('PointerMotionAbsolute','udd',node,endX*(size[0]-1),endY*(size[1]-1))
            finally:
                event('PointerButton','iu',button,0)
    else:
        event('PointerAxis','dd',0.,float(cmd['dy']))
        event('PointerAxis','dd',0.,0.,finish=True)

def keyboard(target,symbols):
    def next_key():
        try:
            sym=next(symbols,None)
            if sym is None:
                emit()
                return False
            guard()
            state=target.get_state_set()
            check(state.contains(Atspi.StateType.FOCUSED) and not state.contains(Atspi.StateType.DEFUNCT)
                  and target.get_role()!=Atspi.Role.PASSWORD_TEXT)
            check(0<sym<=0x1fffffff)
            event('KeyboardKeysym','iu',sym,1)
            event('KeyboardKeysym','iu',sym,0)
            return True
        except Exception: stop()
    GLib.idle_add(next_key)

def command(fd,condition):
    global deadline
    try:
        check(condition==GLib.IO_IN)
        data=json.loads(sys.stdin.buffer.readline(8192))
        op=data['op']
        guard()
        target=focused()
        guard()
        deadline=time.monotonic()+15
        if op=='frame':
            sample=frames.get_property('last-sample')
            if not sample: capture_lost()
            data=sample.get_buffer()
            check(0<data.get_size()<=396000)
            image=base64.b64encode(data.extract_dup(0,data.get_size())).decode('ascii')
            guard()
            emit(image='data:image/jpeg;base64,'+image)
        elif op in ('click','rightClick','doubleClick','move','drag','scroll'):
            pointer(data)
            emit()
        elif op in ('type','key'):
            symbols=[keys[data['key']]] if op=='key' else [Gdk.unicode_to_keyval(ord(c)) for c in data['text']]
            keyboard(target,iter(symbols))
        else: stop()
        return True
    except Exception: stop()

def share(data):
    global session,display,panel,size,node,deadline,frames,frame_at
    deadline=time.monotonic()+min(300,data['until']/1000-time.time())
    GLib.io_add_watch(0,GLib.IO_HUP | GLib.IO_ERR,stop)
    display=Gdk.Display.get_default()
    monitor()
    token='luma'+secrets.token_hex(12)
    session=request(rd,'CreateSession','(a{sv})',session_handle_token=V('s',token))['session_handle']
    check(session==root+'/session/'+sender+'/'+token)
    bus.signal_subscribe(portal,'org.freedesktop.portal.Session','Closed',session,None,
                         Gio.DBusSignalFlags.NONE,stop)
    request(rd,'SelectDevices','(oa{sv})',session,types=V('u',3))
    request(cast,'SelectSources','(oa{sv})',session,types=V('u',1),multiple=V('b',False))
    approved=grant(request(rd,'Start','(osa{sv})',session,''))
    check(approved)
    node,size=approved
    unlocked()
    if monitor()!=size: display_lost()
    check(time.monotonic()<deadline)
    result,fds=bus.call_with_unix_fd_list_sync(portal,root,cast,'OpenPipeWireRemote',
        V('(oa{sv})',(session,{})),GLib.VariantType.new('(h)'),Gio.DBusCallFlags.NONE,2000,None,None)
    fd=fds.get(result.unpack()[0])
    scale=min(1,1024/max(size))
    width,height=[max(2,2*round(n*scale/2)) for n in size]
    pipe=Gst.parse_launch('pipewiresrc name=source ! queue leaky=downstream max-size-buffers=1 ! '
        'videorate drop-only=true max-rate=4 ! videoconvert ! videoscale ! video/x-raw,format=I420,'
        'pixel-aspect-ratio=1/1,width=%d,height=%d ! jpegenc quality=55 ! '
        'appsink name=frames sync=false drop=true max-buffers=1'%(width,height))
    source=pipe.get_by_name('source')
    source.set_property('fd',fd)
    source.set_property('path',str(node))
    frames=pipe.get_by_name('frames')
    # A cached appsink last-sample alone cannot prove the stream is live.
    # Watch arrivals in the streaming thread, never timestamp a cached read.
    frame_at=None
    frames.connect('new-sample',arrived)
    frames.set_property('emit-signals',True)
    messages=pipe.get_bus()
    messages.add_signal_watch()
    messages.connect('message::error',capture_lost)
    messages.connect('message::eos',capture_lost)
    if pipe.set_state(Gst.State.PLAYING)==Gst.StateChangeReturn.FAILURE: capture_lost()
    started=time.monotonic()
    panel=Gtk.Window(title='Luma screen sharing')
    panel.set_accept_focus(False)
    panel.set_keep_above(True)
    panel.set_resizable(False)
    panel.set_border_width(12)
    box=Gtk.Box(spacing=12)
    label=Gtk.Label()
    label.set_text('Sharing with '+data['name']+' · '+data['account']+
                   (' · Reviewed steps enabled' if data['agent'] else ''))
    label.set_max_width_chars(48)
    label.set_line_wrap(True)
    button=Gtk.Button(label='Stop sharing')
    button.connect('clicked',stop)
    box.add(label)
    # A visible elapsed-time indicator lets a damage-driven compositor
    # publish updates even while the shared app is idle. It sends no input.
    elapsed=Gtk.Label(label='0:00')
    box.add(elapsed)
    box.add(button)
    panel.add(box)
    panel.connect('delete-event',stop)
    panel.connect('unmap',stop)
    def state_change(widget,event):
        if event.new_window_state & (Gdk.WindowState.ICONIFIED | Gdk.WindowState.WITHDRAWN): stop()
        return False
    panel.connect('window-state-event',state_change)
    display.connect('monitor-added',display_lost)
    display.connect('monitor-removed',display_lost)
    panel.show_all()
    def watch():
        try:
            guard()
            minutes,seconds=divmod(int(time.monotonic()-started),60)
            elapsed.set_text('%d:%02d'%(minutes,seconds))
        except Exception: stop()
        return True
    def ready():
        global deadline
        try:
            if not frame_at or not frames.get_property('last-sample'):
                if time.monotonic()-started>=8: capture_lost()
                return True
            if not panel.get_mapped(): return True
            guard()
            deadline=time.monotonic()+15
            GLib.io_add_watch(0,GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,command)
            GLib.timeout_add(500,watch)
            emit()
            return False
        except Exception: stop()
    GLib.timeout_add(80,ready)
    GLib.MainLoop().run()

if __name__=='__main__':
    import gi
    for module,version in [('Gst','1.0'),('Gdk','3.0'),('Gtk','3.0'),('Atspi','2.0')]:
        gi.require_version(module,version)
    from gi.repository import Gio,GLib,Gst,Gdk,Gtk,Atspi
    V=GLib.Variant
    check(os.getuid()!=0 and os.getuid()==os.geteuid())
    bus=Gio.bus_get_sync(Gio.BusType.SESSION,None)
    sender=bus.get_unique_name()[1:].replace('.','_')
    system=Gio.bus_get_sync(Gio.BusType.SYSTEM,None)
    seat,=call(system,login,'/org/freedesktop/login1',login+'.Manager','GetSessionByPID','(u)',os.getpid())
    unlocked()
    for api,key,mask in [(rd,'AvailableDeviceTypes',3),(cast,'AvailableSourceTypes',1)]:
        flags,=call(bus,portal,root,props,'Get','(ss)',api,key)
        check(flags & mask==mask)
    enabled,=call(bus,'org.a11y.Bus','/org/a11y/bus',props,'Get','(ss)','org.a11y.Status','IsEnabled')
    check(enabled is True)
    Gst.init(None)
    for factory in ('pipewiresrc','videorate','videoconvert','videoscale','queue','jpegenc','appsink'):
        check(Gst.ElementFactory.find(factory))
    if sys.argv[1:]==['probe']: sys.exit(0)
    check(Atspi.init() in (0,1))
    GLib.set_application_name('Luma')
    data=json.loads(sys.stdin.buffer.readline(8192))
    check(data['op']=='begin')
    share(data)
`

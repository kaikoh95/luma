// These tests exercise the configured model path. Injecting a fake
// availability check alone no longer opts the coordinator into using it.
import {start as coordinator} from '../../hub/server.js'

export async function start(options){
  const app=await (await coordinator(options)).ready
  try{
    const {hub}=app
    if(typeof options.think==='function' && hub.ai.info().appleAvailable && hub.ai.info().provider==='commands')
      await hub.ai.settings({op:'set',provider:'apple',enabled:true},hub.sessions.metrics)
    return app
  }catch(error){
    app.close()
    throw error
  }
}

import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'

const file=name=>fileURLToPath(new URL(name, import.meta.url))
await build({
  entryPoints:[file('./client/auth-client.js')],
  outfile:file('./public/auth-client.js'),
  platform:'browser',format:'esm',bundle:true,target:['safari17','chrome119','firefox120'],
  minify:true,legalComments:'inline',define:{'process.env.NODE_ENV':'"production"'}
})

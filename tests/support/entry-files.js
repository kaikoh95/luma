// Contract 6.3, THE LISTS: what a person or a program starts. Every other file of hub/, web/ and site/ is reached
// from one of these, or stands in one of the three waiting lists.
export const entryFiles = Object.freeze([
  // The hub, as the apps and `npm start` start it.
  'hub/server.js',
  // The launcher that a connected agent starts.
  'hub/luma-mcp.js',
  // node hub/first-start.js --put-back <folder of before>
  'hub/first-start.js',
  // The portal: its server, its Worker and the scripts that build and deploy it.
  'site/server.js',
  'site/cloud/worker.js',
  'site/connector/worker.js',
  'site/cloud/build.js',
  'site/cloud/deploy.js',
  // The hosted door: site/connector/wrangler.json names it.
  'site/connector/worker.js',
  'site/build-auth.js',
  // The pages that a person opens.
  'web/index.html',
  // The page while the hub prepares: hub/start-page.js reads it from the disk.
  'web/start.html',
  'web/install.html',
  'web/install-public.html',
  'web/peer.html',
  'site/public/index.html',
  'site/public/workspace.html',
  'site/public/approve.html',
  'site/public/privacy.html',
  'site/public/public-note.html'
])

// What a build writes, or the server hands out from a package: the repository does not hold it. An import of one of
// these is no fault.
export const builtFiles = Object.freeze(['web/pdf-core.js', 'site/build/cloud/generated.js'])

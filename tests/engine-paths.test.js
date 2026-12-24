import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {paths,sites,siteRows,notModelCalls,todayHub,extended} from './simulator/paths.js';
import {behaviours} from './simulator/behaviours.js';

// The frozen lists of Contract T, written a second time so that a change to the data files shows.
// id | owner | pinned today by | replaced by
const RETIRES=`
relay-request-list | journal | cloud-dispatch: mutations stay in order during slow work, duplicate claims conflict and delivery retries never re-run a command | engine-operations: the same key returns the stored result, also after a restart
job-claim | launch reservation | core: Local dashboard Mac side effects wait for approval and concurrent claims execute only once | engine-executor: a repeat returns the stored receipt
job-sweep | reconciler | today-lost-replies: a lost claim reply leaves the job running until the sweep | engine-reconcile: an executor that kept the receipt settles the operation
paired-task-queue | handoff record | goal-providers: each queued goal is delivered once and only its own receipt can complete it | engine-machine: the handoff is flushed before the launch
paired-task-packet | reconciler | today-lost-replies: a lost paired task packet never ends by itself | engine-machine: a lost launch reply is looked up and never sent again
paired-task-table | launch reservation | linked: a linked computer runs its own chosen goal provider, reports usage and stops advertising when disabled | engine-executor: a dropped result and a second delivery give one launch, also after a restart of the machine
paired-lease-expiry | reconciler | goal-providers: a heartbeat renews the inventory lease and expiry retires pending work without redelivery | engine-machine: lost contact stops the run at its deadline
turn-repeat | journal | sessions: status, turn retries and stopped model output never duplicate or dispatch an action | engine: one commit from three requesters gives one effect and equal receipts when each reply drops
retired-turns | journal | coordination-recovery: an ordinary retry recovers its result, late retries of forgotten, cleared or evicted chats do not repeat work | engine-operations: a short, missing, reused and old key each give their code
restart-rule | reconciler | sessions: restart terminates interrupted planning and keeps existing receipts without replay | engine: a restart starts nothing and reconciles each open operation once
recovery-snapshot | journal | agent-pause: a paused file task survives restart and continues without repeating the write | engine-control: continue runs the blocked step once
replay-guard | journal | agent-auto: a paraphrased machine action cannot run again after log eviction or on a new continuation | engine: a turn that asks twice for the same task in one reply runs it once
model-slot | scheduler | sessions: overlapping chats queue only model calls, cancel independently and keep separate context and usage | engine-limits: the owner enters the model slot first
agent-loop | scheduler | agent-runtime: iterates on tool observations, reports per-chat usage, verifies edited output and forgets the exact workspace | engine-turns: a turn stops at its call bound with what it has
scattered-checks | gate | agent-runtime: shared machine is separately opted in and its owner can withdraw a queued sequence | engine-gate: checks 1 to 6 run again at each later point
auto-approval | gate | agent-schedules: a generated action that differs from the scheduled brief still requires review | engine-gate: the review rule of the row decides who waits for a press
job-approval-fields | gate | outbound-approval: lost capability, offline device, stale destination, expiry and unpair all fail closed | engine-executor: an old epoch, a passed deadline and a missing approver are refused before the effect
review-store | handoff record | agent-handoffs: a fresh request on the same turn wakes an idle watch and rejects the previous response | engine-handoffs: an answer counts once and a repeat returns it
paired-review | handoff record | paired-native: a lost native decision asks for fresh review, and a tampered action or decline never resumes the paired worker | engine-machine: a prompt goes to the owner and is never answered by Luma
native-launch | launch reservation | agent-portal: native failure never replays and only eligible owner requests get this tool | engine-executor: a stop at every write gives one launch or none
native-relaunch | handoff record | agent-portal: native task keeps its owner turn through a device check, a question and a single approval | engine-machine: an expired prompt is a denial and only the owner's continue starts a new attempt
host-returned-action | gate | paired-native: a selected paired provider sends Luma product work back to the owner coordinator | engine-bridge: two bridge calls meant apart stay two, and a repeat returns the receipt
receipt-waiters | reconciler | agent-runtime: targeted device request waits for the actual receipt before finishing, no duplicate execution | engine-reconcile: an executor that kept the receipt settles the operation
workflow-loop | scheduler | luma-agent: Luma draws a real editable workflow, runs exactly its arrows, and waits for human input before handing off | engine-workflow: a resume goes on after the last done or reported step
schedule-start | scheduler | agent-schedules: a pending job prevents overlap and interruption on restart never replays a due request | engine: a scheduled occurrence sent twice, and again after a restart, gives one launch
tool-catalogue | registry | agent-tools: catalog is explicit and closed, and unsupported operations or identities never create workspaces | action-rows-today: the closed list and the registry match both ways
product-save-receipt | journal | luma-agent: owner voice text creates exactly one inert note, workflow and bounded page receipt across repeated turns | engine: a lost commit reply is read back by its operation
direct-chat | scheduler | cli-preferences: saved CLI model and effort reach Chat and Agent after restart and reset cleanly | engine-turns: a clean greeting makes one call, no read and no probe
`.trim().split('\n').map(line=>line.split(' | '));
const LATER={
  5:['plan-outline','assist-plan','note-insights','note-previews','paired-note-job','provider-check','planner-without-turn','universe-learning','universe-classify','desktop-task','beam-replay','beam-turn','note-transcription','classic-goals','planner-wrapper','paired-think'],
  4:['whole-file-save'],
  3:['device-sequence-runner'],
};
const KEEPS=['organizer-equal-text','run-feed','relay-rendezvous','connector-recheck'];

// group | id | today | engine
const KEPT=`
cancellation | stop-waiting-turn | cloud-dispatch: Stop reaches a waiting foreground turn immediately, independent of its ordered lane | engine: a stop goes ahead of every waiting transaction
cancellation | stop-no-late-answer | native-tasks: CLI cancellation kills the task, preserves reported counts and never yields a late answer | engine-machine: a report that arrives after a stop the machine did not hear changes nothing that is shown
cancellation | stop-closes-review | agent-handoffs: Stop, steering, caller abort and shutdown release the pending promise without resubmission | engine-handoffs: a stop closes the open card
cancellation | stopped-output-never-acts | sessions: status, turn retries and stopped model output never duplicate or dispatch an action | engine-turns: a cancelled stream has no effect and a partial tool call never runs
cancellation | disable-ends-run | agent-portal: disabling from a second owner session aborts a running native worker and discards its late file decision | engine-faults: a revoked grant
offline | lease-ends-without-redelivery | goal-providers: a heartbeat renews the inventory lease and expiry retires pending work without redelivery | engine-machine: lost contact stops the run at its deadline
offline | offline-target-refused | outbound-approval: lost capability, offline device, stale destination, expiry and unpair all fail closed | engine-machine: a machine that cannot be reached answers machine_offline and starts nothing
offline | cut-before-delivery | coordination-recovery: receiver disconnect before the HTTP write preserves the batch, disconnect after write never duplicates it | engine-races: a disconnect before acceptance is sent again under its ID
offline | lost-ask-reply | engine-today-chat: a lost turn reply is settled by reading its status | engine-cases-change: lost turn acceptance, lost Save acknowledgement and lost commit reply
privacy | only-owner-runs-provider | agent-portal: native failure never replays and only eligible owner requests get this tool | connections: a member and a guest reach no provider
privacy | search-shows-no-neighbours | agent-auto: Agent follows nextOffset for every note match and never sees private surrounding paragraphs | engine-products: a search shows the match and not the text around it
privacy | references-are-chosen | references: references require explicit selection, include one snapshot and never look up markers inside a copy | engine-context: a chosen note reaches the model and a note that was not chosen does not, whatever its title
privacy | request-needs-live-grant | cloud: encrypted application messages require a unique request, pairing, live grant and device receipt | engine-gate: checks 1 to 6 run again at each later point
recovery | restart-no-replay | sessions: restart terminates interrupted planning and keeps existing receipts without replay | engine: a restart starts nothing and reconciles each open operation once
recovery | late-retry | coordination-recovery: an ordinary retry recovers its result, late retries of forgotten, cleared or evicted chats do not repeat work | engine-operations: the same key returns the stored result, also after a restart
recovery | continue-without-repeat | agent-pause: a paused file task survives restart and continues without repeating the write | engine-control: continue runs the blocked step once
recovery | occurrence-once | agent-schedules: a pending job prevents overlap and interruption on restart never replays a due request | engine: a scheduled occurrence sent twice, and again after a restart, gives one launch
recovery | expired-work-ends | core: expired and interrupted work gets a terminal status and cannot be re-run | engine-handoffs: an expired and a stale card each say so
`.trim().split('\n').map(line=>line.split(' | '));

const PIECE={engine:'engine','engine-machine':'machine','engine-handoffs':'handoffs','engine-turns':'turns','engine-faults':'faults','engine-races':'races','engine-cases-change':'cases-change',connections:'access','engine-products':'products','engine-context':'context','engine-gate':'gate','engine-operations':'operations','engine-control':'control','engine-identity':'operations'};
const TWELVE=['agent-runtime','agent-recovery','agent-workers','usage-report','agent-portal','native-tasks','native-review','paired-native','agent-pause','agent-schedules','goals','luma-agent'].map(name=>`tests/${name}.test.js`);
// A test file from before step 2 that a later piece adds its title to. On the engine's side or in replacedBy a title
// missing there is open, not wrong. Today's side and pinnedBy get no such excuse.
const ADDED_TO=['tests/connections.test.js'];

const root=new URL('../',import.meta.url);
const read=file=>existsSync(new URL(file,root))?readFileSync(new URL(file,root),'utf8'):null;
const titlesIn=source=>new Set([...source.matchAll(/^[ \t]*(?:await )?(?:test|it)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gm)].map(match=>match[2].replace(/\\(.)/g,'$1')));
const ref=text=>{const at=text.indexOf(': ');return {file:`tests/${text.slice(0,at)}.test.js`,title:text.slice(at+2)};};
const npmRuns=file=>/^tests\/[a-z0-9-]+\.test\.js$/.test(file);

// 'proved', 'open' (not yet written) or 'wrong'. A skipped or todo test proves nothing.
function standing({file,title},reader=read,addedTo=[]) {
  if(!npmRuns(file)) return 'wrong';
  const source=reader(file);
  if(source===null) return 'open';
  if(titlesIn(source).has(title)) return 'proved';
  return addedTo.includes(file)?'open':'wrong';
}

const PATTERNS={'callModel(':/\bcallModel\(/g,'agentCompletion(':/\bagentCompletion\(/g,'withModel(':/\bwithModel\(/g,'taskRunner(':/\btaskRunner\(/g,'worker(':/\bworker\(/g,'think(':/\bthink\(/g,'cli(':/\bcli\(/g,'.complete(':/\.complete\(/g};
const OWN=['hub/action-registry.js','hub/action-rows-today.js','hub/action-row-forms.js','hub/action-rows-automations.js','hub/action-rows-chats.js','hub/action-rows-control.js','hub/action-rows-files.js','hub/action-rows-knowledge.js','hub/action-rows-machines.js','hub/action-rows-notes.js','hub/action-rows-web.js','hub/connections.js','hub/connector.js','hub/connector-channel.js','hub/connector-mcp.js','hub/connector-tools.js','hub/luma-mcp.js','hub/references.js','hub/host-secrets.js','hub/workspace.js','hub/workspace-bundle.js','hub/workspace-import.js','hub/workspace-uploads.js','hub/connector-carried.js','hub/parent-pipe.js','hub/dashboard-codes.js','hub/automation-holds.js','hub/automation-rows.js','hub/automations-classic.js','hub/automations-door.js','hub/automations-today.js','hub/beam-flows.js','hub/chat-cards.js','hub/chat-doors.js','hub/chat-history.js','hub/chat-join.js','hub/chat-local.js','hub/chat-marks.js','hub/chat-parts.js','hub/chat-queue.js','hub/chat-sources.js','hub/chat-today.js','hub/clip-store.js','hub/clips-today.js','hub/connector-carrier.js','hub/connector-challenge.js','hub/connector-door.js','hub/connector-gate-results.js','hub/connector-gates.js','hub/connector-hosted.js','hub/connector-paired.js','hub/connector-peer.js','hub/connector-pipe.js','hub/connector-proof.js','hub/connector-route.js','hub/connector-rows.js','hub/connector-setup.js','hub/connector-socket.js','hub/connector-standing.js','hub/connector-watch.js','hub/cutover.js','hub/diagram-index.js','hub/diagram-source.js','hub/goal-runs.js','hub/import-automations.js','hub/import-beam.js','hub/import-chats.js','hub/import-clips.js','hub/import-notes.js','hub/import-providers.js','hub/import-universes.js','hub/import-usage.js','hub/machine-actions.js','hub/machine-doors.js','hub/machine-far.js','hub/machine-link.js','hub/machine-ports.js','hub/migration-proof.js','hub/model-anthropic.js','hub/model-apple.js','hub/model-compatible.js','hub/model-gemini.js','hub/model-ollama.js','hub/model-paired.js','hub/model-port.js','hub/model-program.js','hub/model-wire.js','hub/note-transcripts.js','hub/notes-door.js','hub/notes-files.js','hub/notes-service.js','hub/notes-today.js','hub/page-read.js','hub/portal-port.js','hub/products-automations.js','hub/products-chats.js','hub/products-diagrams.js','hub/products-files.js','hub/products-notes.js','hub/products-universes.js','hub/program-claude.js','hub/program-codex.js','hub/program-gemini.js','hub/program-run.js','hub/provider-catalogue.js','hub/provider-choices.js','hub/provider-doors.js','hub/provider-ports.js','hub/run-session.js','hub/schedule-forms.js','hub/schedule-keeper.js','hub/schedule-times.js','hub/storage-catalogue.js','hub/universe-carry.js','hub/universe-doors.js','hub/universe-keeper.js','hub/universe-learning.js','hub/universe-rows.js','hub/usage-limits.js','hub/usage-view.js','hub/workflow-definition.js','hub/workspace-pages.js','hub/workspace-texts.js'];
const own=file=>OWN.includes(file)||/^hub\/engine[^/]*\.js$/.test(file);
const hubNow=()=>Object.fromEntries(readdirSync(new URL('hub/',root)).filter(name=>name.endsWith('.js')).map(name=>[`hub/${name}`,read(`hub/${name}`)]));

// Every message holds a file, a pattern and numbers. None holds any source.
function callSiteProblems(files,expected=sites,known=todayHub) {
  const problems=[];
  for(const [file,source] of Object.entries(files)) {
    if(own(file)) continue;
    if(!known.includes(file)) problems.push(`${file} is on neither list`);
    for(const [name,pattern] of Object.entries(PATTERNS)) {
      const found=source.match(pattern)?.length||0,listed=expected[file]?.[name]||0;
      if(found!==listed) problems.push(`${file} ${name} listed ${listed}, found ${found}`);
    }
  }
  for(const file of Object.keys(expected)) if(!(file in files)) problems.push(`${file} is listed and missing`);
  return problems;
}
const modelPortProblems=files=>Object.entries(files).filter(([file,source])=>own(file)&&file!=='hub/engine-turns.js'&&source.includes('models.call(')).map(([file])=>`${file} models.call(`);

const byId=new Map(paths.map(row=>[row.id,row]));

test('every model call site has a row',()=>{
  assert.deepEqual(callSiteProblems(hubNow()),[]);
  for(const [file,counts] of Object.entries(sites)) for(const pattern of Object.keys(counts)) {
    const ids=siteRows[file]?.[pattern]||[];
    if(notModelCalls[file]?.[pattern]) { assert.equal(ids.length,0,`${file} ${pattern} has rows and a reason for none`); continue; }
    assert.ok(ids.length,`${file} ${pattern} has no row`);
    for(const id of ids) assert.ok(byId.has(id),`${file} ${pattern} names the unknown row ${id}`);
  }
  for(const [file,patterns] of Object.entries(siteRows)) for(const pattern of Object.keys(patterns)) assert.ok(sites[file]?.[pattern],`${file} ${pattern} has rows and no count`);
});

test('a new call site fails with file, pattern and count, and prints no line of source',()=>{
  const files={'hub/a.js':'const SECRET="words of a source line"; this.callModel(SECRET); callModel(2)','hub/new.js':'x'};
  const problems=callSiteProblems(files,{'hub/a.js':{'callModel(':1}},['hub/a.js']);
  assert.deepEqual(problems,['hub/a.js callModel( listed 1, found 2','hub/new.js is on neither list']);
  assert.doesNotMatch(problems.join('\n'),/SECRET|words of/);
});

test('a new caller of callModel fails',()=>{
  const files=hubNow(),file=Object.keys(sites).find(name=>sites[name]['callModel(']);
  files[file]+='\nawait hub.callModel(prompt);';
  const listed=sites[file]['callModel('];
  assert.deepEqual(callSiteProblems(files),[`${file} callModel( listed ${listed}, found ${listed+1}`]);
  assert.deepEqual(callSiteProblems({...hubNow(),'hub/organizer.js':hubNow()['hub/organizer.js']+'\ncallModel()'}),[`hub/organizer.js callModel( listed ${sites['hub/organizer.js']?.['callModel(']||0}, found ${(sites['hub/organizer.js']?.['callModel(']||0)+1}`]);
});

test("step 2's own files are not counted, and only the turns part calls the model port",()=>{
  const files={'hub/engine-turns.js':'ports.models.call(x)','hub/engine-gate.js':'callModel()','hub/connector.js':'worker()'};
  assert.deepEqual(callSiteProblems(files,{},[]),[]);
  assert.deepEqual(modelPortProblems(files),[]);
  assert.deepEqual(modelPortProblems({'hub/engine-routes.js':'ports.models.call(x)','hub/luma-mcp.js':'models.call()'}),['hub/engine-routes.js models.call(','hub/luma-mcp.js models.call(']);
  assert.deepEqual(modelPortProblems(hubNow()),[]);
  assert.deepEqual(todayHub.filter(own),[]);
});

test('the rows are the frozen list, with no path added, dropped or changed in its decision',()=>{
  const frozen=[...RETIRES.map(([id])=>[id,'retires',6]),...Object.entries(LATER).flatMap(([step,ids])=>ids.map(id=>[id,'later',Number(step)])),...KEEPS.map(id=>[id,'keeps',6])];
  assert.equal(RETIRES.length,28);
  assert.deepEqual(paths.map(row=>[row.id,row.decision,row.step]).sort(),frozen.sort());
  assert.equal(byId.size,paths.length,'an ID stands twice');
  const fields=['id','what','entry','kind','today','owner','decision','step','pinnedBy','replacedBy','note'];
  for(const row of paths) {
    assert.deepEqual(Object.keys(row),fields,row.id);
    assert.ok(row.what,row.id);
    assert.ok(['model-call','effect','state','delivery'].includes(row.kind),row.id);
    assert.ok(['inside-ask','outside-ask'].includes(row.today),row.id);
    assert.ok(['journal','gate','handoff record','reconciler','launch reservation','scheduler','registry','adapter','stays'].includes(row.owner),row.id);
    const [,file,name]=row.entry.match(/^(hub\/[a-z0-9-]+\.js)#([A-Za-z_$][\w$]*)$/)||[];
    assert.ok(file&&todayHub.includes(file),`${row.id}: ${row.entry}`);
    // assert.ok and not assert.match, which would print the whole source file on a failure.
    assert.ok(new RegExp(`(?<![\\w$])${name.replace('$','\\$')}(?![\\w$])`).test(read(file)),`${row.id}: ${row.entry} is not in its file`);
  }
  for(const [id,owner] of RETIRES) assert.equal(byId.get(id).owner,owner,id);
  for(const id of KEEPS) assert.equal(byId.get(id).owner,'stays',id);
  assert.equal(byId.get('planner-wrapper').owner,'adapter');
  const chat=byId.get('direct-chat');
  assert.deepEqual([chat.entry,chat.kind,chat.today],['hub/core.js#conversation','model-call','inside-ask']);
  for(const name of ['withModel(','think(']) assert.ok(siteRows['hub/core.js'][name].includes('direct-chat'),name);
});

test('a retiring row names two real tests that npm test runs, each checked once its file exists',()=>{
  const pkg=JSON.parse(read('package.json'));
  assert.equal(pkg.scripts.test,'node --test tests/*.test.js');
  for(const [id,,pinned,replaced] of RETIRES) {
    const row=byId.get(id);
    assert.deepEqual(row.pinnedBy,ref(pinned),id);
    assert.deepEqual(row.replacedBy,ref(replaced),id);
    for(const [side,excused] of [[row.pinnedBy,[]],[row.replacedBy,ADDED_TO]]) assert.notEqual(standing(side,read,excused),'wrong',`${id}: ${side.file} has no test "${side.title}"`);
  }
  for(const row of paths.filter(row=>row.decision!=='retires')) for(const side of [row.pinnedBy,row.replacedBy]) {
    if(side.none) assert.ok(side.reason,row.id);
    else assert.notEqual(standing(side),'wrong',`${row.id}: ${side.file} has no test "${side.title}"`);
  }
});

test('a title that is still open is printed and never passes as proved',t=>{
  const side={file:'tests/engine-x.test.js',title:"it's done"};
  assert.equal(standing(side,()=>null),'open');
  assert.equal(standing(side,()=>"test('it\\'s done',()=>{});"),'proved');
  assert.equal(standing(side,()=>"test('another',()=>{});"),'wrong');
  assert.equal(standing(side,()=>'// test("it\'s done")'),'wrong');
  assert.equal(standing(side,()=>"test.skip('it\\'s done',()=>{});"),'wrong');
  assert.equal(standing(side,()=>"test('another')",['tests/engine-x.test.js']),'open');
  const open=[];
  for(const row of paths) for(const [side,excused] of [[row.pinnedBy,[]],[row.replacedBy,ADDED_TO]]) if(!side.none&&standing(side,read,excused)==='open') open.push(`open: ${row.id} ${side.file}: ${side.title}`);
  for(const row of behaviours) for(const [side,excused] of [[row.today,[]],[row.engine,ADDED_TO]]) if(side.title&&standing(side,read,excused)==='open') open.push(`open: ${row.id} ${side.file}: ${side.title}`);
  for(const line of open) t.diagnostic(line);
});

test('a browser test never stands as the only proof',()=>{
  assert.equal(standing({file:'tests/agent-ui.js',title:'x'},()=>"test('x')"),'wrong');
  assert.equal(standing({file:'tests/portal-run-alerts-ui.js',title:'x'},()=>null),'wrong');
  const sides=[...paths.flatMap(row=>[row.pinnedBy,row.replacedBy]),...behaviours.flatMap(row=>[row.today,row.engine]),...Object.values(extended).flatMap(row=>row.cases||[])];
  for(const side of sides) if(side.file) assert.ok(npmRuns(side.file),side.file);
});

test('classic goals are tied to no retiring test',()=>{
  const row=byId.get('classic-goals');
  assert.equal(row.decision,'later');
  assert.equal(row.step,5);
  for(const other of paths.filter(row=>row.decision==='retires')) {
    assert.ok(!other.entry.startsWith('hub/goals.js#'),other.id);
    assert.ok(![other.pinnedBy.file,other.replacedBy.file].includes('tests/goals.test.js'),other.id);
  }
});

test('each of the twelve named test files has a new case or a reason',()=>{
  assert.deepEqual(Object.keys(extended),TWELVE);
  const named=new Set([...RETIRES.map(row=>row[3]),...KEPT.map(row=>row[3])].map(text=>JSON.stringify(ref(text))));
  for(const [file,row] of Object.entries(extended)) {
    assert.notEqual(read(file),null,file);
    if(row.cases) {
      assert.ok(row.cases.length,file);
      for(const item of row.cases) assert.ok(named.has(JSON.stringify(item)),`${file}: "${item.title}" is no title of Contract T`);
    } else assert.ok(row.reason,file);
  }
});

test('the relay list, the job claim and the paired task each name the engine part that replaces them',()=>{
  const parts={'relay-request-list':['hub/engine-journal.js','hub/engine-operations.js'],'job-claim':['hub/engine-executor.js'],'paired-task-queue':['hub/engine-journal.js','hub/engine-executor.js'],'paired-task-packet':['hub/engine-journal.js','hub/engine-executor.js'],'paired-task-table':['hub/engine-journal.js','hub/engine-executor.js']};
  for(const [id,files] of Object.entries(parts)) for(const file of files) assert.ok(byId.get(id).note.includes(file),`${id} does not name ${file}`);
});

test('each kept behaviour of the baseline names a test of today and one of the engine, and a title is checked once its file exists',()=>{
  assert.deepEqual(behaviours.map(row=>[row.group,row.id]),KEPT.map(row=>row.slice(0,2)));
  for(const [,id,today,engine] of KEPT) {
    const row=behaviours.find(row=>row.id===id),replaced=ref(engine),name=replaced.file.slice(6,-8);
    assert.ok(row.what,id);
    assert.deepEqual(row.today,ref(today),id);
    assert.deepEqual(row.engine,{piece:PIECE[name],...replaced},id);
    for(const [side,excused] of [[row.today,[]],[row.engine,ADDED_TO]]) assert.notEqual(standing(side,read,excused),'wrong',`${id}: ${side.file} has no test "${side.title}"`);
  }
});

test('the two lists pass with each of the eleven files there or not, and still name any other new hub/connector*.js. Once hub/connector-door.js is there, each of them is reached from it or from hub/luma-mcp.js, and hub/server.js reaches them only through the import() of hub/cutover.js',()=>{
  const door=['route','socket','peer','challenge','proof','gates','gate-results','rows','watch','setup','door']
    .map(name=>`hub/connector-${name}.js`);
  const problems=files=>callSiteProblems(Object.fromEntries(files.map(file=>[file,''])),{});
  for(const file of door) assert.deepEqual(problems([file]),[],file);
  assert.deepEqual(problems(door),[]);
  assert.deepEqual(problems([...door,'hub/connector-stray.js']),['hub/connector-stray.js is on neither list']);
});

// The closed list of what Luma can do today, each with the row that holds it (Contract R, TODAY ACTIONS).
// An ID in the group 'tool' is one that the build's reading tool prints with --ids. A device ID is the
// word of the action type in hub/planner.js:5-19, and an operation of a browser, Beam or a screen is the
// word of its op behind the group's name. The other IDs name what plan 12, Inventory, lists in words.
// Declarations that the reading tool withholds give their IDs and nothing more, so an action that has no
// ID in them is here only when the inventory or unwithheld code names it.
const group=(name,map)=>Object.entries(map).map(([id,registry])=>({id,group:name,registry}))
const same=ids=>Object.fromEntries(ids.map(id=>[id,id]))

export const actions=Object.freeze([
  ...group('tool',{
    ...same(['files.list','files.read','files.search','files.write','files.edit','files.verify','math.calculate',
      'data.query','machines.inspect','apps.search','notes.search','shortcuts.list','agents.delegate','luma.navigate']),
    'machines.act':'machines.command',
    'notes.create':'notes.draft.new',
    'workflows.create':'workflows.save',
    'schedules.list':'automations.list',
    'native.run':'tasks.run',
    'sessions.list':'machines.inspect',
    'sessions.create':'devices.run.session',
    'live.tmux':'machines.inspect',
    'live.resources':'machines.inspect',
    'live.model':'machines.inspect.providers',
    'live.tools':'machines.inspect.providers',
    askUser:'questions.answer',
    waitForUser:'handoffs.take_over'
  }),
  // hub/planner.js:5-19, and the empty tmux session.
  ...group('device',Object.fromEntries(['timer','launch','volume','window','open_url','browse','maps','clipboard',
    'reminder','shortcut','ask_ai','session','note'].map(type=>[type,'devices.run.'+type]))),
  // hub/desktop-task.js
  ...group('desktop',same(['desktop.inspect','desktop.activate'])),
  // hub/live-browser.js:201-235 and :356-462
  ...group('live-browser',{
    'browser.tabs':'browser.read','browser.inspect':'browser.read','browser.controls':'browser.read','browser.scroll':'browser.read',
    'browser.open':'browser.act','browser.navigate':'browser.act','browser.history':'browser.act','browser.switch':'browser.act',
    'browser.close':'browser.act','browser.click':'browser.act','browser.fill':'browser.act','browser.select':'browser.act',
    'browser.handoff':'handoffs.take_over'
  }),
  // hub/beam.js:255-420 and hub/beam-turn.js:68-90
  ...group('beam',{
    'beam.list':'beam.read','beam.state':'beam.read','beam.inspect':'beam.read',
    'beam.open':'beam.act','beam.click':'beam.act','beam.fill':'beam.act','beam.release':'beam.act',
    'beam.workflow':'beam.read','beam.replay':'beam.replay',
    'beam.takeover':'handoffs.take_over','beam.private':'handoffs.take_over',
    'beam.install':'beam.manage','beam.default':'beam.manage','beam.revoke':'beam.manage','beam.disconnect':'beam.manage',
    'beam.record':'beam.record','beam.stopRecord':'beam.record','beam.saveWorkflow':'beam.record'
  }),
  // hub/assist.js, hub/linux-screen.js and hub/windows-screen.js
  ...group('screen',{
    'screen.frame':'screens.view','screen.click':'screens.control','screen.scroll':'screens.control',
    'screen.type':'screens.control','screen.key':'screens.control','screen.share':'screens.control',
    'screen.phone_preview':'phone.preview'
  }),
  // What the app and the portal let the owner do (plan 12, Inventory).
  ...group('ui-command',{
    'chat.ask':'luma.ask','chat.steer':'luma.steer','chat.pause':'luma.pause','chat.continue':'luma.continue',
    'chat.stop':'luma.stop','chat.status':'luma.status','chat.progress':'luma.check',
    'chat.list':'chats.list.own','chat.open':'chats.read.own','chat.list_other':'chats.list.owner','chat.open_other':'chats.read.owner',
    'chat.type':'chats.type','chat.manage':'chats.manage','chat.queue_follow_up':'followups.queue',
    'question.answer':'questions.answer','card.answer':'approvals.answer','approval.standing':'handoffs.standing_approval',
    'provider.answer_prompt':'providers.answer_prompt','provider.manage':'providers.manage','history.open':'history.read',
    'file.import':'files.import','file.export':'files.export','session.control':'sessions.control',
    'timer.list':'timers.list','timer.change':'timers.change',
    'note.open':'notes.read','note.diagram_query':'diagrams.query','note.change':'notes.draft.change','note.save':'notes.save',
    'note.publish':'notes.publish','note.writing_preview':'notes.preview','item.delete':'items.delete',
    'media.transcript':'media.read','media.capture':'media.capture','page.read':'web.read',
    'workflow.read':'automations.read','workflow.draft':'automations.draft','workflow.dry_run':'automations.check',
    'workflow.run':'automations.run','workflow.save':'workflows.save','workflow.activate':'workflows.activate',
    'schedule.change':'schedules.change','goal.routine':'goals.routine',
    'universe.search':'universe.search','universe.read':'universe.read','universe.write':'universe.write',
    'clipboard.history':'clipboard.history','tools.manage':'tools.manage','trust.manage':'trust.manage',
    'settings.change':'settings.change','coordinator.manage':'coordinator.manage'
  }),
  // hub/feature-routes.js:90-122 and hub/agent-connectors.js:86-139
  ...group('connector',{route:'skills.use','connectors.call':'connectors.call'}),
  // hub/server.js:385-582, hub/cloud.js:577-644 and hub/universe-transfer.js:23 (plan 12, Inventory)
  ...group('internal',{'internal.relay':'internal.relay'})
].map(Object.freeze))

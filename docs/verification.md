# Verify Luma

[Build and test](../README.md#build-and-test) · [First device](#first-live-device-check) · [Release checks](../scripts/build-release.md)

## Remote controls in chat

- In both workspaces, try **Use browsers** and **Use desktops** at phone and desktop widths. Reopen each viewer after **Back to chat**. Check that the draft, scroll position and session survive. Start from a completed chat and verify **Hand to Luma** adds one task there. Compare with starting from **Remotes**.
- On a test desktop, check click, tap, wheel, vertical swipe, physical typing and **Keyboard**. Verify Tab and Escape stay local on a physical keyboard. Hide the viewer during delayed input, reopen it promptly and check that stale commands never replay. A review needs a fresh frame.
- Use a test screen without private content. Check that **Share desktop screenshots** starts off for each task and appears only for supported connections. Verify **Screenshots on**, takeover, resuming, task completion and provider changes. Check that images never enter chat history. Confirm phone previews stay view-only.

## Version 0.6.76

- [Pair each phone](mobile.md). Check that history and automatic capture start off. Try text only, files only and both together. Copy one new item, return to Luma and check the recipient in desktop, portal and phone views. Verify image and document bytes on both direct and encrypted connections.
- Test denied paste access, an unreadable item and the system file picker. Cancel a partial upload, disable sync, then unpair during another transfer. Verify no partial file appears. Check the quota, same-account visibility and a second account with no access.
- Enable task previews for an owner phone. Check the originating chat during a supported task. Request a screen share, decline once, then accept a new request. Check scope, next turn, page changes, Stop, phone lock, connection loss and unpairing. Verify that no preview enters a receipt, a saved chat or a model request.
- Open fixed workspace links on both platforms and recheck native links. Test invalid paths and logged-out navigation.

## Version 0.6.75

- Start a native task in the app and portal. Have the worker request a device check, then a preference, then approval for one action. Open another page, return via **Chats → Needs you** and complete each request. Check the same chat, destination, elapsed time and usage.
- Repeat on a paired Mac. Decline once, change the selection, disconnect and try an old response. Confirm no task restarts and no private prompt appears in the activity feed.
- With a supported Codex CLI, use an isolated test profile to check a command review. Confirm its command and folder appear before approval. Check that a stale answer, cancellation, changed target or additional permission request cannot authorize a command.

## Version 0.6.74

- Follow the iOS and Android cards on the homepage. Reopen each guide from its link, check the steps and copy its prompt. Compare the prompt with **Settings → Install Luma** in the app and portal.
- Open the shared phone setup link on a computer. Check the platform, source link and pairing steps. Deny clipboard access and copy manually. Switch back to a desktop download.
- Sign out in another tab with an update available. Confirm that the workspace shows the sign-in page without a session warning or stale account controls.

## Version 0.6.73

- In both workspaces, clear an existing note, navigate away and reopen the draft. Check that **Publish** updates your private notebook. Verify that conflicting changes from another device leave your draft intact.
- Generate a preview from a selection, change pages, then return. Reopen the result in **AI previews**. Simulate a lost response to the initial request and a failed history read. Verify one model invocation and no automatic edit. Test publishing, copying, deletion, replacement after edits and account changes.
- Follow the [phone guide](mobile.md). Test an owner invitation, a member invitation and a revoked device. Check direct and encrypted connections. Verify that a phone with no model can still receive supported actions. With a ready model, try a question and a timer proposal with coordinator AI disabled. Decline the proposal once, then approve a new one. Withdraw model availability and verify the route is unavailable.
- Check the header, floating chat, call, work and wake graphics at phone and desktop sizes. Verify normal and reduced motion, both themes, keyboard access and large display scale.

## Version 0.6.72

- Export PNG and JSON from a note, a chat drawing and a workflow before and after saving. Check the entire image at different zoom levels. Verify arrow directions, disconnected objects, instructions, machine names and settings in the JSON. Confirm the Mac Save panel offers the corresponding file and cancels without writing it.
- Open a signed-out workspace link, including one for a specific page. Check that the main button and header Login lead directly to kaikoh.io. Verify the return page, expired session, storage failure and retry.
- Add instructions to a machine, an arrow and a shape. Insert the shape into a workflow and move it to the opposite side of the canvas. Check that review numbers, step receipts, destination, provider settings, previous result and instructions follow the arrows.
- In a note and chat, edit a drawing with instructions on nodes and arrows, then reopen it. Ask about an incoming handoff. Check that the drawing alone starts no work.

## Version 0.6.71

- On the app and portal dashboards, select **Reviews needed**. Match the count to **Chats → Needs you**. Confirm normal running, archived and paused chats stay out of the count.
- From **Remotes → Desktops**, connect to a Mac, try **Share once**, end sharing and request again. Choose **Connect and remember…** on the Mac and confirm using macOS. Check the Stop Sharing indicator appears before input. Reconnect from the same owner pairing. Repeat with a linked Mac. Check other pairings still require review, revocation stops the session and missing permissions block input.
- Test with and without Luma access. Leave a draft in a chat, then hand off a desktop task. Confirm the task has a fresh context, the draft survives, and only tasks you chose to save appear in their own chats.

## Version 0.6.70

- Throttle the account lookup on the public homepage and Account. Check for placeholders on first paint and a single transition to the correct view. Refocusing a signed-in page should leave its content visible.
- At 360 and 1,440 px in both workspaces, open the provider, model, effort and permission menus. Check that options fill separate rows. In portal chat, verify that the external provider notice names the computer running the model.
- Hold Command on a Mac or Control on a PC in both workspaces. Compare the sidebar labels and shortcut columns. Hold Option or Alt for the alternate shortcuts. Try Option+Shift+2 or Alt+Shift+2 when the browser reserves the number keys.
- With a workspace update available, check that the portal account indicator fits on the avatar at phone and desktop widths. Open the account menu to review the update.
- Open and fold the sidebar at 1,505 px. The overview cards and page content should line up with both edges of a workspace banner. Check Settings, Account and the libraries again at 810, 780 and 320 px.

## Version 0.6.69

- Click **View note**, copy text, switch apps, return and press Escape. The button should regain focus without a ring. Tab and Shift+Tab should show the ring on the next control.
- Click the chat input and use the keyboard to select text. Check that only the caret or selection appears. Verify keyboard shortcuts that move focus still show where it went.

## Version 0.6.68

- Sign in from **Local** and from the desktop account menu. Verify the same confirmation code flow. Check **Settings → Account** on desktop and web, refresh an earlier desktop sign-in and confirm signing out clears the status. While returning to the web workspace, check that only the loading screen appears before the workspace.
- At a banner width of 560 pixels or less, check that the Mac permission banner shows its heading and opens the review from anywhere on the row. At wider widths, check the machine and permission details.
- Open a note by pointer and press Escape. Focus should return quietly. Use Tab to reach **View note**, open it and press Escape. The return target should now have a visible ring.
- Add two files between lines of a note, reopen it in the other workspace, and check that the files stay in place. Verify formatted text, a table and a drawing in the Notes list. Enlarge a drawing and zoom, then return to the same preview.
- In a workflow, connect two nodes, bend the arrow, reconnect an end and resize a shape at different zoom levels. Test Backspace with a selected node and while typing a label. Reopen immediately after Escape. Verify the draft survives and that visual annotations do not change the route.

## Version 0.6.66

- On a Mac with a supported Codex profile, scan in **Luma intelligence**. Compare the default values in desktop and portal settings with the chat picker. Pin a different value, change the local profile, then return the field to **Default**.
- Verify the planner inherits supported model, effort and sandbox settings without loading personal instructions, connectors or approval policies. Check that a native task still uses its normal profile.
- Compare **Run usage** before and after the change. Check that an explicit chat choice wins, reported values take priority, and previous runs keep their original values.

## Version 0.6.65

- Open **Chat settings** in the app, floating panel and web workspace. Check that provider, model, effort and permission options appear one per row. Try a narrow window, long labels, keyboard navigation, Escape and both themes.
- Check the desktop and web chat transcript for a single **Run usage** disclosure per run. Open **Usage** from the workspace and compare the same run.
- On a Mac with Codex, compare an isolated planning call and a native task with different CLI settings. Confirm explicit choices and provider reports take precedence. Check an older run and a CLI with no supported lookup.

## Version 0.6.64

- Open a public site in **Remotes → Browsers** in the app and portal. Check a page without form controls, a redirect, a page that refreshes itself and a site that refuses access. Verify the viewer recovers or explains the refusal without repeating any click.
- Hand a tab to Luma on a local and a paired machine. After a successful task, open the same tab in the reply and the Luma panel, then close it. Check that viewing creates no extra chat or model call and that revoking access clears the viewer.
- Compare the run details in a reply and **Usage**. Check a provider that reports its settings, one with explicit choices and one using CLI defaults. Check a run from an earlier build.
- Run `node scripts/sync-setup-prompt.js --check`. Compare the public prompt, the install guide and a single-platform prompt. Check that a phone points to the web workspace and a private install keeps its own download instructions.

## Version 0.6.63

- Check the public home page and **Settings → Luma intelligence** on desktop and web. Confirm both explain whose AI account is used and how provider rates apply.
- Start a Luma chat and delegate a task to another machine. Check the task card, provider, destination and AI host while it runs and when it needs review. Open the task from the main chat and from the Luma panel.
- In **Usage**, search by machine, provider or parent title. Check that **Open parent chat** returns to the correct conversation. A deleted parent or a matching ID from another sender should give no shortcut.
- Compare the conversation receipt with the individual calls. Delegated work has its own subtotal and counts once in account totals. Try a provider with no price or token report, then check that old entries remain separate.

## Version 0.6.62

- Open a signed-out workspace with an expired login. Check that the page has a single sign-in message. Try **Login** and the center button, close with Escape, then continue with kaikoh.io and verify the original section reopens.
- Check the appearance control on Home, Get Luma and Privacy at phone and desktop sizes. The icon and menu should stay inside the viewport.
- Leave a request pending and visit Notes, Goals and Settings. Check that the queue stays available in the app and portal. With a missing Mac permission, look for **Review permissions** above the page. Low storage should reappear once access is restored.

## Version 0.6.61

- Archive a running chat. Confirm that only **Archived** lists it in Chats, its pending requests still reach the banner and restoring it preserves its messages. Check both sides of a linked workspace.
- Start a voice call and watch the receiver lift. Check the listening tilt, speaking mouth, pause and hang-up in the header and panel. Try a question, a private review, switching pages and returning from the background. Repeat at phone width with reduced motion.
- Open a public page from **Remotes → Browsers**, interact with a control and close the tab. Check that no chat was added. Try again with **Hand to Luma** and check that one chat opens, keeping the same tab through takeover, expansion and handback.
- Compare the model, effort and permission settings in a run and in **Usage**. Check a provider that reports only some fields and an older run with no settings.
- Press Escape with a running chat behind a dialog, the Chats list or the Luma popup. Each press should dismiss only the top surface. In the main chat, press Escape again and verify that only the current turn stops and unsent text stays in the composer.
- Try ⌘⇧H on Mac or Ctrl+Shift+H on Windows and Linux with the sidebar folded. Confirm Workspace Home opens and the original chat keeps running.
- Check that ⌘1 through ⌘8 follow the sidebar order from Chats to Advanced. Try Ctrl on Windows or Alt+Shift with the same numbers in the portal.

## Version 0.6.50

- Open Agent settings in the app and portal. Change provider and confirm that its available models, effort levels and permission options appear. Scan again without saving. Check that a draft still uses the same model.
- In Advanced, attach two disposable tmux sessions on the same machine. Switch between them while output is arriving. Verify that only the expanded session receives input. Detach either session and check the other remains connected.
- Check the header mascot while idle, working and waiting for a reply. Repeat on a phone and with reduced motion enabled.

## Version 0.6.49

- At phone and desktop widths, check that the app and portal have no **New chat** button beside the Luma mascot. Open the sidebar to start a new chat, then return to the previous draft.

## Version 0.6.48

- In **Settings → Install Luma**, check each platform’s download and AI prompt. Compare with the public `/install` page. Verify the QR opens GitHub’s latest release.
- In a signed-out portal, open the top-right account menu. Check Appearance, Sign in and, when enabled, Create account. Confirm sign-in returns to the requested page.
- Start a chat and check the mascot in the header during work and after completion. Select it to open Luma. Try **More actions** with the keyboard and on a narrow screen.
- In an existing conversation, open **Chat files** from the paperclip. Switch conversations and check that the file list changes.

## Version 0.6.47

- In both the app and portal, attach a Markdown file to a draft. Switch chats and return. Check the machine and **Chat settings**, then ask Luma to make a note from the file. Open it from the result.
- Open the portal while the coordinator is offline. Restore connectivity and verify the same Constellation returns without repeating the task.

## Version 0.6.46

- Open a new chat in the app and portal. The composer sits near the bottom. Type a long draft and open the keyboard on a phone. The box should grow upward and keep Send visible.

## Version 0.6.45

- Start two goals with different providers. Check the chosen machine, chat receipts and usage. Disconnect a test machine mid-run and verify no duplicate or fallback run.
- From **Advanced → Screen sharing**, scan the screen QR code. Verify it opens **Remotes → Desktops** in your signed-in portal without requesting access. Choose **Request control**, review the request on the host and stop sharing from either side.
- Check Chats, Notes, Goals, Schedules and Workflows while loading, empty and populated on desktop and phone. Check keyboard access, reduced motion and both themes.
- Scroll the terminal input completely offscreen in a phone browser. Tap a sequence of letters on the Luma keyboard. The keys should stay in place.

## Version 0.6.44

- Attach a disposable tmux session and paste from the controlling phone or computer. Try denying clipboard access, reviewing multiple lines and detaching before a paste resolves. No paste should send Enter.
- Switch the on-screen keyboard layout and tap keys near the bottom of the page. The terminal controls should stay in place.

## Version 0.6.43

- In **Advanced**, attach a disposable session on Mac or Linux. Check physical Tab, reverse Tab, Esc then Tab, function keys, modifiers, Mac line editing and non-Latin input using the device keyboard.
- Scroll back one line and sideways. Typing should keep the page and scrollback steady. Return to the bottom and confirm new lines stay visible. Repeat from a narrow web workspace.

## Version 0.6.42

- Start a public live tab from chat. Review a button from the linked workspace. Let a preview expire, refresh it and test one replacement. Change the proposed control before approval and check that Luma skips the changed action. A private step must open a separate public page.
- Choose **Take over tab**, **Expand browser** and **Back to chat**. Confirm that the agent remains paused until you select **Hand back to agent** and that takeover and handback use the same tab.
- Share a test desktop. Stop it, then try lock and display disconnection separately. Check that frames and input stop, other machine tasks stay independent and a new share requires valid access.

## Version 0.6.41

- Select the Luma mascot in the desktop app and a linked web workspace. Switch pages with a draft, dictate a note and request a workflow. Check the saved text and the original draft.
- Try interruption, pause, mute and ending the call. Check a provider change, disconnected machine and approval handoff. The microphone must stay off after disconnecting.
- In the Mac app, try ⌘L, Float, Restore and a disposable app task. In a browser, check Alt+Shift+L opens Luma and ⌘L or Ctrl+L still focuses the address bar. Confirm the stop control stays visible and changing windows stops actions.

## Version 0.6.40

- Open Remotes with ⌘2 or Ctrl 2 and Advanced with ⌘8 or Ctrl 8. Use Settings to reach Constellation and History. Check appearance in the sidebar profile menu.
- On Mac, choose **All Chats** from the menu bar with Luma hidden. Check **File → Transcribe Recording** on macOS 26 or later.
- In **Install on another device**, visit GitHub and check Back from the QR code, AI prompt and install steps. Only the explicit copy button should change the clipboard.
- Choose a workflow and a note with `@`. Check the exact copies in the sent message. Test a machine change and disconnection before sending.
- Open **Settings → Account** in the desktop and web workspaces. Reload the page, return to Settings, and check the sidebar account menu at phone and desktop sizes. Verify the appearance choices and support link stay together.
- In **Work on screen**, check that Enter and **Review task** open the same review. Verify typing with an input method and holding Enter do not submit twice.
- Test chats, goals, schedules and workflow edits in both the app and web workspace. Use a visual workflow with two phases, a Human question and an unavailable AI choice. Check that the pending banner remains available off the chat, that each decision resumes only its own step, and that declining prevents dispatch.
- Check the portal at 320 and 390 pixels, then at desktop width. Open a page link and reload it. Confirm the keyboard focus ring follows the control.
- Attach to a disposable tmux session, type, detach and confirm the session survives. Check that revoking access ends input.
- Record a short sample with permission. Stop, play the file and check that it stays on the original computer.

<details>
<summary>Earlier release checks</summary>

## Version 0.6.31

- Synthetic coordinator and portal tests exercised both orders of sign-in and pairing. Separate accounts with the same email kept distinct grants. A member could request only the shared action. Revoking a share and removing a member left the owner linked after restart.
- Desktop and portal fixtures covered showing results in chat, clipboard paging and retention, keyboard navigation and switching accounts. Screen and input tests used synthetic receivers. No private screens or clipboard contents were used.
- Mac checks verify the launcher and installed helper separately. macOS grants remain a local user decision. Windows and Linux checks do not replace physical-device testing.

## Version 0.6.30

- Two temporary coordinators exchanged a full synthetic frame and a single click through a pinned connection. The next identical frame returned an acknowledgement. Encrypted test routes covered account separation, oversized frame limits, approval, stop, loss of a receiver and a stale command.
- A real Codex worker made two decisions on synthetic accessible controls, selecting the Gallery tab and then finishing. Synthetic tests cover takeover during a pending call, provider changes, replacement controls, repeated selections and revocation. No personal display was captured or controlled.
- Browser tests used a synthetic PDF, audio and a shared image on both desktop and portal. They exercised PDF page and text views, zoom, playback through expansion, invalid files, table and Markdown rendering, and closing previews when the workspace changes.
- Mac accessibility tests used synthetic controls. Windows cross-compilation, protocol checks and simulated Wayland tests cannot verify real Windows or Linux capture, permission pickers or input. Test on consenting physical desktops before relying on those features.

## Version 0.6.29

- A live Codex provider in a temporary owner workspace used five calls to open an isolated Chromium tab, fill a field, click a button, hand the page to a test user and read the updated heading. The site, account and review decisions were synthetic. The test never used a real login.
- Browser checks cover replacement of controls during review, cancellation, a private screen, a premature handback, a takeover during planning, network restrictions and cleanup. A visible browser on a Mac loaded the public Luma homepage, scrolled to Common questions and expanded the requested answer. Tests cannot establish compatibility with every site.
- Linked chat tests check a request to the coordinator by role, a resource check on another computer, return receipts and missing destinations. Windows checks exercise protocol and application logic on the build machine. The native Windows desktop was not run.

- Temporary portal and coordinator profiles verify that new encrypted access details and chat snapshots persist only on the coordinator. Tests cover cross-account rejection, simultaneous claims, revision conflicts, a lost migration acknowledgement, an offline Constellation and removal.
- Custom-domain checks exercise a disposable checkout and verify that a build for another portal cannot reuse the original registration. The [self-hosting guide](self-hosting.md) includes a Mac and Cloudflare Tunnel example.
- Constellation contrast tests sample actual backgrounds in light and dark mode. Portal checks cover support and privacy links at desktop and phone widths.

## Version 0.6.28

- Synthetic user directories and provider fixtures verify that discovery returns labels only. Tests exercise opt-in sharing, stale revisions, provider handoffs, skill loading, revocation and rejection of a different account.
- Distribution checks cover the four desktop download links and mobile availability notices. Mobile source and protocol tests remain in the repository.

- Independent Linux, Windows and Mac coordinator fixtures discover different model catalogs. Tests change Chat, restart, check defaults, deny member changes and reject stale consent. A simulated model sees only selected note text and custom instructions.
- Desktop and linked web tests cover full-page editing, Markdown and rich text, delayed autosave acknowledgements, conflicts, reload by ID, keyboard navigation, 320px layouts and a11y checks. A second write must use the version acknowledged by the first.
- Synthetic media streams exercise shared audio, microphone mixing, video, an interrupted picker, browser Stop and streamed writes. Mac tests cover capture lifecycle, destinations and audio mixing. These tests do not capture a personal screen, microphone or live meeting.
- Local transcript fixtures cover UTF-8 text, VTT, SRT and labelled JSON, timestamps, literal content, bounded imports and undo.

## Version 0.6.27

- A live Agent turn can pause between two supported operations for an owner to complete one manual device step. Tests verify the original chat and selected device, refusal, cancellation, offline and replaced devices, revocation, and continued execution after hand-back.
- Desktop and portal tests cover waiting cards, keyboard navigation and a 320px viewport. The portal uses a synthetic Mac display and a disposable account. Pending requests and active shares block continuation until released. No personal display was captured.
- Screen tests verify that a stale frame tag or new session receives a fresh image. A match can return a small acknowledgement. Controls still require a recent frame.
- A release now rejects tracked accounting files and sensitive paths, even outside the packaging list.

## Version 0.6.26

The isolated Chromium suite checked two visible documents in one browser context, tab selection, closing a tab, reloading a page, stale references, safe text highlights and abort cleanup. Synthetic sessions compared pages, turned back and paused for a private step. A simulated access refusal stopped public requests without automatically retrying.

Desktop and linked owner tests exercise exact website review, keyboard activation and a decision-only response with no private browser content. These tests do not sign in to external websites or grant Agent a personal browser session.

## Version 0.6.25

A disposable owner chat in Chrome paused for a question, survived reload, resumed the original model turn and showed one final answer. The linked workspace tests exercised all three card types, uncertain delivery, stale requests, offline recovery, keyboard input and a 320-pixel viewport. Coordinator tests checked a second chat, linked-owner encryption, permission changes, declined requests, expired turns, shutdown and absence of raw requests or answers from the saved run.

Synthetic public pages exercised same-site references, Unicode text, manual review and an isolated Chromium window. Injected DNS and HTTPS fixtures checked the public address policy, TLS identity, cancellation, response validation and timeouts. The browser test loaded no live website or signed-in profile. These fixtures do not establish compatibility with individual sites.

The Mac activity indicator distinguished pending owner questions from working tasks. Tests tracked wait time independently of model time, including overlapping chats, Stop and restart. A live Codex check in a disposable owner workspace asked a two-option question and returned the selected option in the same turn on the second call.

## Version 0.6.24

A long-run check used a synthetic planner and the real coordinator with a saved two-step configuration and only the calculator selected. All 1,001 planning decisions received all 14 available built-ins on the test Mac. The run performed 999 calculations, saved a verified file on step 1,000 and finished on the next decision. The activity log kept the latest 32 steps and the total count. Replaying the same turn caused no additional decisions. The synthetic planner did not contact a live provider.

A disposable coordinator checked owner tool status in both chat modes over the encrypted link. The reply matched the available built-ins and coordinator version. A member could not see the owner’s settings. These checks used no provider calls or machine actions and disclosed no connector endpoint or schema.

The portal revision tests checked the asset URL and session header, older and out-of-order responses, repeated session checks, sign-out and a fresh tab opened without a referrer or opener. At phone width, a keyboard user could find the update and keep the existing draft and selection.

## Version 0.6.23

The file question checks used disposable desktop and portal sessions. Tests covered 320-pixel layouts, text selection, existing drafts, paused or active work, account changes, changed metadata and leaving the preview before a check finished. Preparing a question sent no chat turn.

Synthetic sessions paged through 150 matching lines and 75 grouped totals. Tool tests compared complete results at both observation sizes, including Unicode, mixed line endings, masked values and a search across 32,768 matching lines. A separate Codex CLI check grouped 150 synthetic rows into three teams, saved the expected totals in JSON and preserved the source. Replaying that turn issued no additional model request.

A second check ran Codex through the desktop browser UI at a phone width. A free-form routine opened the correct weekly review without creating a schedule. Opening a table while another reply arrived left it readable. Once the run finished, Ask Agent selected the editable question. Sending the edited request saved both expected grouped totals while preserving the source.

## Version 0.6.22

Draft tests used disposable coordinators and synthetic owner sessions. A supported timed request produced no device action, schedule or provider call until review. The tests checked that editing the task did not change the target, a stale or superseded turn could not be saved, and a lost reply or repeated submission did not create a second schedule. Separate checks covered literal notes and timers, time zones, clock changes and missing times.

Desktop and linked workspace tests checked focus, retained drafts, access changes and cancellation. The encrypted portal fixture also covered 320-pixel layouts and keyboard navigation.

A Codex CLI check on an isolated coordinator proposed a Friday 17:00 UTC draft in one model call. Replaying the turn did not create a schedule, call the provider again or issue a device action. Synthetic planners read a document with repeated sections and emoji through its final character using both provider page sizes. Repeating the same page still triggered the duplicate check.

## Version 0.6.21

Synthetic native clients paused a verified task and reviewed the original chat, machine and provider before continuing. Fixtures covered stale settings, encrypted requests, missing permissions, previous turns and uncertain replies. No native device interaction was tested.

Agent result tests traversed 463 uneven records in order and retrieved excerpts from all 31 matching notes across multiple model decisions. The mock model received excerpts without unrelated notes or the text outside each excerpt.

The desktop and encrypted portal tests verified the same review workflow on checklist items. Only the chosen task was used for goal and schedule drafts. Reopening the form, changing a target, losing access or switching account could not carry forward prior scheduling consent. Stale, completed and deleted tasks were rejected. Older coordinator replies required matching versions and text.

The short verification read returned the note identifier, version and line number, without note contents. Tests confirmed no changes to the original checklist and no saved goal or schedule from opening or canceling a review. All tests used disposable data and synthetic schedules.

## Version 0.6.20

Windows mode tests covered explicit Chat choice, fresh Agent defaults, legacy coordinators and steering. Paired client tests used synthetic accounts and model responses. Windows checks ran through the cross-build and protocol fixtures. Native app behavior on those devices still needs a hands-on check.

Synthetic transcripts up to 160,000 characters reassembled exactly. The tests covered Unicode boundaries, CRLF, timestamps, manual excerpts, changes during a pending preview and explicit discard. With a 3,500-line transcript in a narrow owner workspace, only the selected sentence reached the coordinator and mock model. The separate note and unselected text stayed out of the request.

The 3,500-line Chromium insertion took about 12 seconds in one baseline check, and 54 ms in one optimized portal sample on this Mac. This measures insertion, excluding model time. Playback, transcript content and provider responses were synthetic. The Mac text export policy was tested on temporary files. No private recording, live microphone or native save dialog was used.

## Version 0.6.19

Model-led Agent tests used a saved two-step limit, a partial tool list and 56 consecutive decisions. Every decision saw the full built-in catalog. A 40-action sequence delivered all 40 verified results exactly once. A separate run failed on action 75, preserved the error in both the immediate reply and history and sent no later actions. Tests also covered cancellation, restart recovery, stale settings, denied member access, shared-device revocation, external provider consent, connector selection and schedule migration. All machine actions in these cases used fixtures.

The session view passed tests on the desktop dashboard and encrypted owner workspace. Version 0.6.19 requested totals and names separately. Tests used synthetic labels and covered closing, changing pages, going offline, changing accounts, revoking access, canceling a delayed request and reordering results. Opening the Constellation alone did not trigger a read. No label went into a local chat, retained workspace history or browser storage.

Browser checks covered 320-pixel layouts, keyboard navigation, filtering, partial replies, focus recovery, accessibility and clean disposal. No test attached to a terminal or read pane contents.

## Version 0.6.18

All 519 coordinator and shared tests, 67 portal service tests, 15 packaging tests and 10 retention and wrapper tests passed. The full browser suite caught a mismatch between visible filter counts and accessible button names. Both now use the same text. The full rerun and the focused regression test with WCAG 2.1 A checks passed.

The owner workspace test created a note using a reviewed AI preview, verified no automatic save, then pinned, searched and updated it through the encrypted connection. The workflow kept the note out of chat history and browser storage. A blocked clipboard still offered the original Markdown. A separate test completed 125 consecutive searches and verified that pinning and completing a task still succeeded afterward.

The desktop tests exercised delayed searches, out-of-order refreshes, editing and deletion conflicts, preserved drafts and keyboard focus. Shared UI tests covered 320-pixel layouts, selected checklist lines, code blocks, open tasks and exact tag searches. Recording playback tests used synthetic data and covered unseekable audio, marker cleanup, 71 time markers and no automatic playback. Audio capture quality was not assessed.

## Version 0.6.17

Node 24 passed 510 coordinator and shared tests and 67 portal service tests. Fifteen release checks and ten retention and wrapper checks passed. Windows passed the cross-build checks.

The owner editor tests cover reviewed AI suggestions, provider changes, account changes, denied permission, selected text, editing conflicts, keyboard navigation, accessibility and 320-pixel layouts. A local Apple Intelligence preview of a synthetic meeting produced action items, recorded a usage entry and created no saved note.

Recording tests used synthetic streams and speech results. They cover consent, pause and resume, local-only speech, cleanup, interruption, download and limits. Mac tests cover origin, frame, trusted gestures, local file selection and cancellation. No live microphone or private recording was used. Actual system permission prompts, audio quality and language availability still require a device check.

## Version 0.6.16

Node 24 passed 506 coordinator and shared tests plus 67 portal service tests. Packaging passed 14 cases and the wrapper and retention checks passed 10. The Windows checks ran from a cross-build.

Live checks covered explicit tool receipts, 48 steps with only the latest 32 retained, a follow-up edit interrupted by another pause, two destinations, conflicting receipts, and JSON and CSV validation before commit. A bad edit kept the previous bytes. Compact session summaries omitted individual filenames.

A live local tmux read returned six labels matching the inventory in 16 ms on one sample. No labels were logged. Synthetic tests covered sessions disappearing or changing during lookup, unusual names, unsupported commands, revoked access and count-only reads with no name lookup. The encrypted workspace allowed a short refresh only after a real same-chat result.

## Version 0.6.15

Node 24 passed 488 coordinator and shared tests and 67 portal service tests. Fourteen packaging tests and ten retention and wrapper tests passed.

The encrypted owner portal test got distinct tmux replies for new turns, replayed one turn without a second read and dropped a response after revocation. It kept names out of event labels and later model context. A disposable coordinator on the development Mac queried the actual default tmux server in Agent mode with zero model calls. Tests did not attach to sessions or access their contents.

A synthetic dashboard with unchanged history fell from 86,871 to 2,187 bytes on refresh. A separate menu status request used 82 bytes compared with 479,689 for its full state. Tests covered cleared clips and notes, account changes, stale responses, working and approval-only transitions and release of the Mac power request on disconnect. Alert tests used simulated notification permission and delivery.

## Version 0.6.14

Node 24 passed 476 coordinator and shared tests, 67 portal tests, 14 release tests and 10 wrapper and retention cases.

Scheduled Agent tests verified owner-only creation, encrypted web delivery, exact-turn recovery, usage after follow-ups and restart, consent changes, device removal, missed slots and a task waiting behind six busy chats. The test PC received one reviewed note and returned one receipt. In another case 81 automatic runs preserved the original personal chat. A held action never ran after Stop.

Desktop and portal browser checks covered a 320-pixel layout, keyboard access, confirmation, draft retention, reopening active and completed runs, stale scope, removal and receipts. No real recurrence was enabled on the host.

## Version 0.6.13

Node 24 passed 460 coordinator and shared tests, 67 portal tests, 14 packaging tests and 10 wrapper and retention cases. A held model, four waiting chats and a simulated three-hour jump exercised first-in, first-out scheduling, cancellation at handoff, shutdown and independent usage. The rate limit fixture wrote one file, delayed a rejected planning request and let a second chat finish during the delay. Tests also covered Stop during the delay, retry exhaustion, malformed responses, usage and manual limits.

A 49-round run counted all 48 tool steps while retaining details for 32. The browser suites checked distinct elapsed and model times, narrow layouts, keyboard focus and older records. Physical phone and Windows UI tests remain outstanding.

## Version 0.6.12

Node 24 passed 453 hub and shared tests and 67 portal tests. The release suite passed 14 cases, plus 10 wrapper and portal retention cases. The Windows protocol tests ran under the Mac SDK. The phone checks used host-side protocol fixtures.

Auto finished a task after more than three simulated hours of progress, saving the expected file. Other cases covered Stop, revocation, repeated work, a failed receipt, a changed app catalog and an offline destination. A two-device fixture kept the second request off its target until the first receipt arrived. A separate sender review sent only the exact ID and an empty JSON object.

An encrypted fixture exercised four concurrent update readers and Stop. Desktop, direct browser, linked Mac and portal tests checked chat switching, missed updates, stale results, elapsed time, controls during a pending request, retention of the draft and final reply, and 320-pixel layouts. These tests used simulated device data.

## Version 0.6.11

Node 24 passed 422 coordinator and shared tests and 67 portal tests. Release checks passed 14 packaging cases and 10 build and portal retention cases. A simultaneous desktop relaunch test held one browser opening across two requests and a fallback poll.

Two disposable coordinators used their paired, certificate-pinned Mac transport on loopback. A synthetic screen adapter returned a 180 KB preview and one proposed button. The receiving coordinator rejected remote consent, a different target and further requests after revocation. The direct browser test checked marker placement on a scaled image, review and one press. The portal test also checked machine switching and encrypted chat restore. Synthetic Mac tests covered setup, window identity, visibility, ambiguous titles and focus changes. No live Mac screen was captured or controlled.

Browser checks covered initial focus, typing, pointer and simulated touch, Tab and Shift+Tab, shortcuts, forced colors and the no-script fallback. Table previews ran in Chromium and offscreen Mac WebKit. The 320-pixel layout, paging, filtering, numeric summaries, stable sorting and literal handling of cell text were tested with fixtures. A repeat visit to the temporary portal needed no new script or stylesheet requests after the first 25. Both visits checked the browser session.

## Version 0.6.10

Node 24 passed 403 coordinator and shared module tests and 66 portal service tests. A browser using a temporary account downloaded the daily report, opened the file picker, confirmed an import and sent a follow-up request. A simulated model chose **Query a table** on the real coordinator. The returned sum matched an independent count of the original CSV. Preparing, exporting and importing the file created no chat turn.

Import tests exercised the 16 KiB limit, UTF-8 byte order marks, line endings, unsupported names, duplicate names, file integrity and quota handling. The coordinator rejected a stale settings revision, a new turn, revocation during a pending copy and a pending device job even after a later reply. Browser tests covered cancellation, lost replies, keyboard focus, preserved drafts, narrow layouts and simulated mobile backgrounding.

Report tests included a leap day, quiet and untracked dates, unknown and partial charges, invalid counters and exclusion of private text. Offscreen Mac WebKit sent both report sizes through a native message handler and Luma’s filename validator. Save and cancellation responses were simulated. These checks do not exercise an actual user’s files or physical phone.

## Version 0.6.9

Node 24 passed 380 coordinator and shared module tests and 66 portal service tests. Schedule previews matched the next three coordinator slots for 10,032 schedules across 418 runtime time zones. Separate tests cover both occurrences of a repeated hour, a missing hour, the half-hour transition on Lord Howe Island, local weekends, a weekday clock change in Cairo and preservation of the original local time when renaming.

Desktop and web form tests include keyboard use and 320-pixel layouts. An encrypted relay check cancelled a skip, confirmed a second review, then reloaded the schedule. The approval stayed intact and no run was recorded. Server cases cover duplicate submissions, competing edits, active work, pause, restart, manual runs and consecutive skips.

A browser test holds a synthetic screen refresh while a previously approved sharing session is active. The review button is unavailable during the refresh. Releasing it sends no input. A new click after the refresh sends the reviewed step once. No real screen or keyboard is involved.

## Version 0.6.8

Node 24 passed 368 coordinator and shared module tests and 66 portal service tests. Browser checks followed a link to each of eight workspace panels. Password and Google PKCE fixtures returned to Settings and Usage respectively. The linked workspace opened a confirmed paused task from Activity by keyboard and required a reviewed message before continuing.

An encrypted relay test found a saved report after an ordinary chat reply and a reload. It verified the file without starting another turn and preserved an unsent draft. Separate cases cover a changed file, a revoked grant, forgetting and recreating a chat, and switching accounts during a read. The desktop browser test used a stand-in for the native Save dialog.

Five isolated installer tests cover update, concurrent deployment, preflight failure, rollback and a failed restore. The tests replace service commands with local fixtures and check that unrelated folders and state survive. Five build wrapper tests and fourteen packaging tests also passed.

## Version 0.6.7

Node 24 passed 353 coordinator and shared module tests and 66 portal service tests. In a linked browser test, a model response arrived after Pause. The usage report updated from one call to two while the late answer stayed out of chat. Only sending the reviewed follow-up started a new turn.

They cover late usage, missing counts, cache tokens, small costs and partially priced external calls. The desktop test keeps the full step list and the expanded receipt during a late update. Windows keyboard focus restoration still needs testing in a Windows window. The mobile checks do not exercise a phone display.

## Version 0.6.6

Node 24 passed 353 coordinator and shared module tests and 66 portal service tests. The Pause cases hold a provider open, pause at a verified boundary and then inject a late decision to write a file. The file is never created. An encrypted relay test confirms a second sender cannot pause the task. Tests also cover restart, withdrawn permissions, stale clicks, a write in progress and a first step with no verified results.

Desktop and portal checks include a 320-pixel viewport, keyboard controls, draft retention and explicit Continue. Five isolated build wrapper tests cover the local Mac and Windows scripts, including checking that an idle compiler cannot retain the Windows publish lock.

## Version 0.6.5

Node 24 passed 345 coordinator and shared module tests and 66 portal service tests. Eleven recovery cases start disposable coordinators from copies of interrupted tasks. Verified writes and calculations survive a restart. Two restarts preserve an edited follow-up. A simulated provider limit pauses after verified work. No recovery is offered for Stop, revoked access, a write awaiting verification, an unresolved machine action or a task without verified work. A continuation using a stale settings revision is rejected before sending a model request.

## Version 0.6.4

Node 24 passed 334 coordinator and shared module tests and 66 portal service tests. The shared session search tests cover case and accent matching, a title and model in the same query, duplicate chat identifiers across senders and ambiguous or removed history entries. Search excludes draft text, message bodies and identifiers. The portal service test checks that the search module uses the same version as the workspace.

## Version 0.6.3

Node 24 passed 332 coordinator tests and 66 portal service tests. The daily usage cases cover a model call that crosses midnight, leap day, 30-day retention, sparse activity, account separation, persisted counters and older profiles with no daily records. They also verify that earlier all-time usage remains intact. Tests ran with Singapore and Los Angeles time zones.

The portal and coordinator use the same chart. Browser fixtures check it at a 320-pixel width with keyboard navigation, retained focus when new data arrives, partial costs and earlier coordinators. A service test checks the revisioned stylesheet and nested JavaScript import used after a deployment.

## Version 0.6.2

Node 24 passed 328 coordinator tests and 65 portal service tests. The provider check tests cover the saved model and owner grants, quota and sign-in errors, invalid responses, use of reported counts, interruption, a second tab and coordinator shutdown. They verify that a response suggesting an action cannot create a machine job.

Calculator tests verify that a literal expression can write its result without sending a model prompt. They compare the tool receipt, saved text and reply and check handling of existing files, malformed formulas, permissions and manual limits.

The Apple silicon desktop tests passed with a rebuilt development app. Four isolated script tests exercise local build behavior.

## Version 0.6.1

Node 24 passed 319 coordinator tests and 65 portal service tests. The run-usage tests verify a partial turn, replay of the completed request, the next turn in the same chat, older saved history and access from a different sender. Browser fixtures cover unknown costs, partial costs, estimated tokens, keyboard focus and mobile displays. Native tests check sign-in and provider-limit messages using simulated responses.

Eleven release tests cover integrity checks, concurrent builds, failed replacement, automatic cleanup and restoring a marked workspace after interruption. Starting a second build while the first holds the lock fails before staging more files.

## Version 0.6.0

Node 24 passed 316 coordinator tests and 65 portal service tests. A synthetic task completed 49 planning rounds and kept the latest 32 activity entries. Resuming work checks the latest checkpoint, sender, chat and machine. The linked owner can change settings. Tests covered stale settings, withdrawal of permission during a model call, tool consent and account isolation.

A live Codex check on Apple silicon used a disposable coordinator with only the calculator and text writer enabled. It multiplied 45 by 83, saved the result and finished in three planning calls. Luma read back `3735` in the same workspace. The CLI reported 27,158 tokens across the three calls. Timing and token use vary by model. Claude and Gemini response handling was tested with fixtures. A live account is required to check their responses on each installation.

The [release builder](../scripts/build-release.md) verifies a clean main checkout and replaces the local download set with an atomic directory exchange.

## Web workspace update after 0.5.2

Node 24 passed 286 root tests and 65 portal service tests. Browser checks verified that searching the current Constellation opens the intended conversation, that a draft retains its selection and that unsent text in a new conversation stays in that tab. Activity checks covered a device approval behind 12 newer receipts and a reopened scheduled draft. No new desktop or mobile package is needed for this update.

In the local `tests/workspace-reconnect-ui.js` fixture, four independent browser profiles following one running turn made 18 state requests and four transcript reads in 10.8 seconds. Stop appeared in 54 ms with both a state read and a history save deliberately stalled. The fixture also tested a lost approval response, avoided repeating the action and verified that membership checks still run during a retry delay. These times exclude the public network and vary between runs.

Chat deletion checks for concurrent edits before removing coordinator files. The coordinator and portal store changes separately. If a new message arrives during cleanup, the transcript can remain for review after the coordinator has already removed its old files.

## Version 0.5.2

Node 24 passed 282 coordinator tests and 55 portal service tests with zero skips. A second window joined a running conversation, preserved its own draft and respected a history clear. Recovery cases covered a disconnected receiver, lost acknowledgments, blocked actions, interrupted model responses and unpairing while offline. The schedule tests reopened an older writing run, prevented overlap and checked receipts after a restart.

These measurements use disposable local fixtures. They exclude internet latency and are reproducible with the tests below. Compression depends strongly on the actual data.

| Fixture | Observation |
| --- | --- |
| `tests/cloud-dispatch.test.js` | During a 731 ms synthetic model wait, 12 state reads completed with a 2.5 ms median and 6.3 ms maximum. |
| `tests/workspace-sync.test.js` | A 43,842-byte encrypted state response became 626 bytes when only machine presence and CPU changed. A separate highly repetitive 845,542-byte multilingual history fit in a roughly 14 KB encrypted response. |
| `site/account-links.test.js` and `site/workspace-chat.test.js` | An unchanged 131,095-byte history response became 109 bytes. A second append needed a single request. |
| `tests/desktop-performance-ui.js` | With 2,100 turns, 100 jobs and 50 clips, a burst of focus events kept one state read in flight. Twelve result recoveries used at most four concurrent reads and two local history writes. |

The bundled Apple silicon runtime used Apple Intelligence in a disposable profile. The calculator saved 3741 to a file and its SHA-256 matched after restart. Retrying a completed chat returned the same reply without a second model call. Non-Mac platform checks have the same limits as 0.5.1.

## Version 0.5.1

All 248 coordinator and 52 portal service tests passed on Node 24. The Mac build passed checks for Dock metadata, duplicate launch selection, window recovery, menu navigation and the optional permission guide. Permission tests used synthetic states. A separate discovery run used the bundled Mac build and a minimal launch environment. It identified all three installed CLIs, checked their eligibility and left the active model unchanged. The packaged Apple Intelligence helper wrote and recovered a verified file across restarts.

Run `python3 scripts/verify-installers.py <distribution-folder>` on the build Mac to repeat the release checks. All nine deliverables matched their SHA-256 manifests. The verifier loaded each packaged desktop coordinator with the build Mac’s Node and a disposable profile. No physical phone, simulator, native Linux session or Windows desktop was used.

## Version 0.5.0

Node 24 passed 243 coordinator tests and 52 portal service tests. Agent cases include per-account and per-tool permissions, revocation during a run, duplicate submissions, steering, file verification and cleanup, connector grants, model usage and waiting for a receiving device to finish. The browser tests check focus, multiline selections, progress, reviewing actions and opening saved files.

On an Apple silicon Mac, Apple Intelligence calculated 87 × 43, saved 3741 to a verified text file and created a separate Markdown checklist. A live navigation prediction for “Open Safari and go to Reddit” produced a Safari request for https://www.reddit.com/. An isolated receiver recorded the action and returned the receipt. No browser was opened for this test.

The Windows client was cross-compiled. No physical phone installation, simulator, Windows GUI session or paid model call was used in these tests. Provider and connector integration tests used local fixtures.

## Version 0.4.2

Node 24 passed 202 coordinator tests and 52 portal service tests. Session cases cover the same turn arriving twice, a browser leaving and returning, two browsers recovering the same reply, interruption during a model response, restart during a pending receipt, changed account permissions and one reviewed plan spanning a Mac and a phone. A private HTTP fixture verified that stopping a custom Ollama request closes its connection and frees the coordinator for a new turn.

The desktop and portal browser tests exercised provider setup, consent, cost estimates, screen-reader labels, narrow layouts, steering, stopped turns and encrypted chat recovery. Live Apple Intelligence completed a writing goal, resolved a Safari destination without opening it and proposed a routine. External provider responses, credentials and key storage used test fixtures. No paid inference was requested.

The Mac app compiled for Apple silicon. The permission guide used simulated grants. The icon sources were checked separately. The Windows client cross-compiled for x64. Mobile and Windows protocol suites used disposable coordinators. No simulator, physical phone, Windows desktop or live external provider was involved.

## Version 0.4.1

Checks used disposable coordinators, synthetic accounts and simulated device actions. Node 24 passed 160 coordinator tests and 51 portal service tests. Coverage includes automatic execution on the same account, separate approval for shared machines, owner-scoped scheduling, stale authorizations, dropped receipts, local model selection and read-only tmux observations. The browser test checked a same-account note and cancellation of a shared request. Model routing and tmux permissions used fixtures. Additional live Apple Intelligence checks resolved a browser destination, planned a weekday sequence and completed a writing goal within its word limit. The navigation check declined the proposed launch.

The light and dark launcher images passed separate checks. The Windows client cross-compiled for x64. Swift, Java and .NET integration checks ran against temporary coordinators on macOS. These checks leave physical device UI, platform permissions and external app handoffs for a live test.

Run `npm test` for coordinator checks, `npm run test:ui` for browser workflows and `npm run test:portal` for portal accounts, appearance preferences, synced clips, schedules, notes, timers and model selection. See the [build guide](../README.md#build-and-test) for dependencies.

## Earlier platform checks

The earlier development builds covered the following surfaces. The public download path needs no VPN. The separate optional private installer and signed-out browser were also tested on a numeric Tailscale address. No public DNS, public certificates, Serve, Funnel or network policy changes were used.

The visible Stop control, screen capture and remote input were tested with simulated screens or isolated fixtures. A physical assisted-control session has not been run. Review [screen permissions and limits](control.md) before use.

The tests used disposable hubs and synthetic devices for pairing and actions. An isolated client also paired on this Mac’s own Tailscale IPv4 address. This verifies the local transport. It leaves a connection from a second physical machine and the household’s access rules untested.

| Surface | Tested here | Further verification |
|---|---|---|
| Hub | 114 Node tests covering account isolation, approvals, browser sessions, one-use links, file handling, revocation, schedules, deadlines, restart, cross-device routines, AI constraints, installer hashes and Mac pairing | Run a multi-device test on real Wi-Fi across sleep and network changes |
| Web | Eight Chrome workflows covered owner and paired browser views, desktop and phone layouts, light and dark appearance, file previews, goals, scheduling, editing, sharing and session revocation. Browser clipboard writes were simulated. WebKit loaded the owner dashboard, native bridges and menu destinations. | Check everyday workflows and accessibility preferences in each browser in use |
| Mac | Apple silicon bundle, ad hoc signature, bundled Node startup, 55 helper checks, global clipboard shortcut registration, real isolated pasteboard image and file restoration, receipt tracking and offscreen WebKit | Confirm notification permission, live shortcuts and window movement on the intended Mac |
| Apple Intelligence | A real local writing goal produced a draft, critique, revision and saved note. The real outline helper suggested volume, app launch and timer steps from a focus brief. A live request opened Reddit in Safari. A weekday request produced a plan for navigation, a ten-minute wait and Calendar. It was left unstarted in a temporary hub. | Quality varies by prompt and available model. Review facts and actions |
| Windows | Built a self-contained x64 executable. The .NET network client completed real hub tests on macOS for pairing, clipboard, goals, pending actions, rejection and retries | The Windows UI, DPAPI storage and OS actions require verification on Windows |

Client integration suites use deterministic model outputs to make the writing cases repeatable. The real model checks were separate. With the Mac helpers built and Apple Intelligence enabled, run `node tests/model-smoke.js` to check the live writing workflow in isolation. The [walkthrough](Luma-preview.mp4) is a recording of a local two-step routine. The [dashboard screenshot](screens/dashboard.png) uses isolated test devices and example receipts. No paid API or cloud service was provisioned.

</details>

## First live device check

1. [Install](install.md) and pair two test computers. Use non-sensitive test data.
2. Send a note to the second computer. Check the receipt and the saved note.
3. Start a goal. Open its chat and verify the result and usage.
4. Test clipboard sync with text, an image and a document. Check each file on the receiving computer.
5. Check that an unrelated account cannot control the device. Unpair it and confirm updates stop.

## Reproduction

Use the commands in the [main guide](../README.md). To check a running private install service on this Mac without making changes, run `node tests/private-install-smoke.js`. To verify packaged downloads, run `cd releases && shasum -a 256 -c SHA256SUMS`. To record the demo with local Chrome and FFmpeg, run `node scripts/demo.js`. The product mark can be redrawn from the project root with `python3 scripts/orb.py` in an environment with NumPy and Pillow.

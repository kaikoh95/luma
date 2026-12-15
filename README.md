# Luma

Coordinate AI agents across your paired computers. Give each task its own chat, follow the work as it happens and schedule routines to run again. Luma uses the apps, models, assistants and tools already available on your machines. Choose a **Mac, Windows PC or Linux computer** as your coordinator.

[Download v0.6.36](https://github.com/kaikoh95/luma/releases/tag/v0.6.36) · [Installation guide and AI prompt](docs/install.md) · [Luma portal](https://luma.kaikoh.io) · [Self-host the portal](docs/self-hosting.md) · [Watch the walkthrough](docs/Luma-preview.mp4) · [Build checks and known gaps](docs/verification.md)

## Work on several tasks at once

Ask an agent in one chat to analyse an expense report while another turns a meeting transcript into a checklist. Choose a machine for each task, switch chats without losing progress and pause or steer the run that needs attention. The coordinator accepts up to six queued or running chats per sender. Model calls take turns, while tool work and human review can overlap. Screen control is exclusive to one live session at a time.

## Your machines and your data

**Your computers do the work.** The [web workspace](https://luma.kaikoh.io/workspace) lets you choose a machine in your account or shared group, send requests and follow progress. Your coordinator checks permissions and sends each action to the selected computer. You can close the tab while work continues.

**You choose who can use each machine.** New accounts start with no device access. Group members and Luma staff have no default control permissions. To share a machine with another account, its owner must grant specific actions under **Accounts** and can revoke them there. A separate screen permission lets the host approve each session. A Mac owner can grant ongoing access to a specific owner pairing.

**Choose how to connect.**

- **Direct pairing** lets you work on your private network without a Luma portal account. Leave Luma sync off to keep your tasks and chat history off Luma’s hosted servers.
- **Hosted sync** lets you sign in from any browser. Keep your coordinator online. It stores your encrypted pool access details and recent web chats. The portal relays these in memory. It retains account, access and routing records, and it can derive the workspace key at sign-in. Use a portal operator you trust.
- **Your own portal** is an option if you prefer to run the service yourself. [Clone Luma and follow the Mac setup guide](docs/self-hosting.md) to serve the web workspace from a local Mac through a dedicated Cloudflare Tunnel. The example keeps the owner dashboard private. Build the clients for your domain before pairing. You can use Luma without our portal.

Your coordinator stores notes, schedules and synced clipboard history. Anything you include in a web chat can become part of its history. If you choose an external AI provider or connector, it receives the information sent to it. [How data is handled](#privacy-and-limits) · [Privacy policy](https://luma.kaikoh.io/privacy)

[Buy Me a Coffee](https://buymeacoffee.com/kaikoh) to support Luma’s development. Contributions are optional.

![Luma running on a Mac](docs/screens/welcome.png)

## Work with Agent

Choose **Agent** beside the chat input on the coordinator or [linked web workspace](https://luma.kaikoh.io/workspace). Try `Use the calculator to multiply 87 by 43 and save the result in totals.txt.` Open the file in the conversation to check it. Use **Steer** or **Stop** during a task. When **Continue** appears on an incomplete result, review the saved work, edit the follow-up and send it in the same chat on the original machine.

To [analyze a local file](docs/agent.md#add-a-file-to-an-agent-chat), open **Chat files → Add file** in a completed Agent chat. Review a TXT, Markdown, CSV or JSON file up to 16 KiB and choose **Add to chat**. Your next Agent request can use the copy. Keep sensitive information out of files shared with external providers.

**[Work together in a live tab](docs/agent.md#work-in-a-live-tab).** Choose the coordinator in an owner Agent chat, then ask Luma to use a live browser tab. Review clicks, text entry and selections in chat. Choose **Take over tab** to handle a step on that computer and **Hand back to agent** to continue on the updated page. The selected model can see visible content after handback. Luma uses a fresh window of installed Chrome, Edge or Chromium. No extension or separate agent browser account is needed.

You can also [answer questions in chat](docs/agent.md#answer-a-live-question) or [compare public pages](docs/agent.md#read-a-public-page) using the text reader.

[Ask Agent about a file](docs/agent.md#ask-about-a-saved-file) from a verified preview. Review the editable question before sending it. Try asking for totals by team in a new CSV.

[Preview tables](docs/agent.md#check-a-table-without-a-model-call) in CSV and flat JSON files. Search rows and choose a column to sort or check totals locally. **Text** always shows the original.

Open **Chat files** in a conversation to find saved reports from earlier turns. To pick up paused work, open **Ready to continue** in the [web Activity panel](https://luma.kaikoh.io/workspace#activity) or **Activity** on the desktop. Review the original task before sending a follow-up.

Open [**Activity → Work in progress**](docs/screens/work-in-progress.png) on the desktop or in the portal to find chats that need a decision, see which machine is working and return to the task. Reviews appear first. Finished work leaves the list, and device receipts stay in **Activity**.

In either chat mode the owner can type `/tools` to check the coordinator version, built-ins and approved connector count without a model call. The pool owner can open **Settings → Agent settings** on the coordinator or **Workspace settings → Configure Agent** in a linked owner browser. Choose a provider and review the built-in tools. New Agent chats use all available built-ins. The model keeps working while it makes progress, with no preset number of steps. Each provider call can incur charges even when the browser is closed. These choices apply across the owner’s linked clients. [Set up tools and review access](docs/agent.md).

[Write notes and record meetings](docs/notes.md) in the local dashboard and your owner workspace. Edit formatted text on a dedicated page, review a speaker-labelled transcript and ask a model about a selection. With permission, save microphone audio, shared sound or screen video locally. Turn a reviewed checklist item into a goal or scheduled Agent task.

In **Advanced**, the pool owner can select a Mac or Linux machine to see its tmux sessions. Choose **Attach** to view and type in the active pane inside Luma. **Detach** leaves the session running. A linked desktop needs an approved screen session to show its list. Remote typing requires [tmux access](docs/install.md#attach-to-an-existing-tmux-session).

[Review verified results](docs/agent.md#check-what-was-delivered) as Agent saves named files, runs calculations or receives machine receipts. Open the file to check the work.

[Follow work while away](docs/agent.md#follow-work-while-away) with optional browser alerts or the Mac menu’s **Keep Mac awake during Agent work** setting. Both start off.

Try `Every Monday at 8:10 am UTC, summarize my meeting notes` in Agent chat and choose **Review schedule**. You can also [schedule an Agent task](docs/agent.md#schedule-agent-tasks) from **Schedules** on the coordinator or in your linked owner workspace. Each run gets a fresh chat, its own files and a usage receipt. Choose a machine, review the current provider and tools, then confirm the timing. Machine actions from scheduled chats wait for review.

Follow [live progress in chat](docs/agent.md#follow-a-long-running-task) from the desktop, web portal, linked Mac or Windows app. For example, try `On Studio, open Calendar then on Desk PC, set a 5 minute timer` in Agent mode. Use names from your own pool. Luma checks the list first and waits for each machine’s receipt before sending the next action. Eligible commands on your own devices can run immediately.

Open **Agent settings → Models by feature** to see what this coordinator can use. Choose separate models for Chat and Agent. In Notes, use **Writing tools** to set a writing model. **Skills & connectors** shows which integrations run through another assistant. Finding an installed tool does not grant permission to use it or confirm that you’re signed in. [Set up your AI providers](docs/ai.md)

## Start here

1. Choose an always-available computer from the first three rows below. Download its package and [verify the SHA-256 checksum](docs/install.md#verify-the-download) before opening it.
2. Start the coordinator. In its dashboard, open **Machine pool → Set up pool** and give the computer a name such as `Studio`. Keep it running and awake while other devices need it.
3. Send `Set a 5 minute timer` to that computer. Review the duration and choose **Approve & run**. You can try this before adding another device.
4. Install Luma on another device. On trusted Wi-Fi, open **Accounts → Pair device** on the coordinator, select your account and the reachable address, then choose **Create pairing code**. Scan or paste the one-use invitation in the receiving app within five minutes.
5. Select your new device under the message box. Send `Note bring the tickets`. With both devices on your account, Luma can save the note immediately. Check the receipt on the sender. On a phone, open the [web workspace](https://luma.kaikoh.io/workspace). Native iOS and Android apps are coming soon. This repository currently includes desktop and web clients only.

| Platform | v0.6.36 package | First launch |
| --- | --- | --- |
| Apple silicon Mac | [Mac installer](https://github.com/kaikoh95/luma/releases/download/v0.6.36/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/luma/releases/download/v0.6.36/Luma-macOS-arm64.zip) | Open the DMG, drag Luma to Applications, eject the disk and open Luma. The [menu bar](mac/README.md) keeps the coordinator running when you close its window. |
| Windows x64 | [Windows ZIP](https://github.com/kaikoh95/luma/releases/download/v0.6.36/Luma-Windows-x64.zip) | Extract the entire ZIP. Open `Luma.exe` and choose **Start coordinator**. To receive [native Windows actions](windows/README.md), pair the app with the chosen coordinator. |
| Linux desktop | [x64 archive](https://github.com/kaikoh95/luma/releases/download/v0.6.36/Luma-Linux-x64.tar.gz) · [arm64 archive](https://github.com/kaikoh95/luma/releases/download/v0.6.36/Luma-Linux-arm64.tar.gz) | Extract the archive. In its folder run `./Luma.sh` as your regular user. Keep the terminal open. |
| iOS and Android | Coming soon | Use the [web workspace](https://luma.kaikoh.io/workspace) in a mobile browser. |
| Browser | [Encrypted web workspace](https://luma.kaikoh.io/workspace) | Link a pool once. Sign in to the same account in any browser to use your authorized machines and continue recent web chats. |

These are development packages. The Mac app has an ad hoc signature without Apple notarization, and Windows is unsigned. Use [additional checksums](https://github.com/kaikoh95/luma/releases/download/v0.6.36/Luma-Extras-SHA256SUMS) for the Mac disk image and the [icon pack](https://github.com/kaikoh95/luma/releases/download/v0.6.36/Luma-App-Icons.zip). Check the other packages in [SHA256SUMS](https://github.com/kaikoh95/luma/releases/download/v0.6.36/SHA256SUMS). If the operating system blocks a build, stop and verify it with the publisher.

On a Mac, enable [launch at login and automatic recovery](docs/mac-login.md) to keep a coordinator available after you log back in. The [portal monitor](docs/portal-monitor.md) runs separately on the portal host.

## Choose a connection

**New portal accounts start with no device access.** Public GitHub downloads require neither an account nor a VPN. Local pairing works without a website login. The coordinator owner chooses what each person can use.

| Connection | When to use it | How to connect |
| --- | --- | --- |
| Direct private Wi-Fi | Installed apps on a trusted network, including full clipboard history and file transfer | Choose the coordinator’s reachable Wi-Fi address under **Accounts → Pair device**. |
| Luma sync | Encrypted tasks, web chats, schedules and synced clips | Choose **Sign in** in the desktop dashboard, then **Pair this workspace**. Keep the coordinator online. |
| Optional Tailscale | Direct connections across networks, including shared clips, files and private browser profiles | Use the coordinator’s Tailscale address for an installed app. For a private browser, enable private web access and use **Link browser**. Follow the [Tailscale guide](docs/tailscale.md). |

Luma sync and direct Wi-Fi work without Tailscale. Both web workspaces can request a supervised session on an eligible Mac coordinator. Use a direct connection to [share new clipboard items](#clipboard-history). A typed `Copy hello` command writes text on the selected machine independently of clipboard history.

**Your computer.** In the desktop dashboard choose **Sign in**. Check the account and compare the code in your browser. The computer appears under **Signed-in computers**. Choose **Pair this workspace** on the computer and confirm in the browser to use its machines. Already paired through a setup code? Sign in on the computer with the same verified account to keep the existing link.

**Another person.** On the coordinator open **Accounts → Add pool member**. Use **Pair device** on that member’s row. Choose **Pair web workspace** and send them the one-use link privately. The first verified account to redeem it claims the link. They sign in to their own workspace and choose **Link pool**. Use **Share device** to grant only the machines and actions you intend. A member can also pair an installed app with a separate **Pair app** invitation. Keep owner invitations for yourself.

**Returning in another browser.** Sign in with the same verified identity. Your links stay paired until removed or disconnected. One-time invitations expire after five minutes. Signing out ends only the current browser session. [Setup and access controls](docs/install.md#return-to-your-web-workspace)

To connect another desktop dashboard, use **Accounts → Join another coordinator** and paste an app invitation. **Open linked workspace** shows that account’s requests separately. A linked computer reports its supported actions and may supply app and browser names for routing. A linked browser can send requests and review results. Only installed machines receive device actions.

**Requests work in both directions.** From a paired computer, try `Check CPU on the coordinator`. From the coordinator, try `On Studio, check memory` using the other computer’s name. Device actions return their receipt to the requesting chat. The coordinator still runs the model and checks the sender’s permissions. Pairing a different account does not grant control over its devices.

[Connection walkthrough](docs/install.md#connect-another-device) · [Self-hosting](docs/self-hosting.md) · [Install page](docs/screens/installer.png) · [Browser on a phone](docs/screens/browser-phone.png)

## Inside the [web workspace](https://luma.kaikoh.io/workspace)

Select your pool at the top. In **Companion**, pick a machine under **Run on** and try `Show CPU usage`. Open **Machine pool** to compare availability and supported actions. **Recent chats** follows your verified sign-in across browsers.

Choose **Light**, **Dark**, or **System** in the sidebar. Luma remembers your choice separately in the desktop app and each browser. **System** follows your device as the day changes.

| Tab | What you can do |
| --- | --- |
| Goals | Preview a routine, choose compatible machines for individual steps and start it. When AI is enabled, draft and revise writing or ask for an editable plan. |
| Schedules | Create a run from a new plan, a saved goal or a repeatable completed request. Edit timing, pause, resume or run now and check previous runs. |
| Clipboard | Find text and files shared by your account’s devices. Copy text, preview supported media or download a file. |
| Notes & timers | The pool owner can edit coordinator notes and start, restart or stop coordinator timers. Notes and timers saved on other machines stay there. |
| Activity | Review paused work in **Ready to continue** or jump to an active chat, scheduled run or approval. Inspect recent receipts and cancel pending work before a machine claims it. |
| Usage | Inspect daily tokens, calls and costs for 7 or 30 days, all-time totals and per-chat details. |
| Settings | Link another pool, check the active model, pin actions to machines or manage synced history and access. Pool owners can also configure Agent. |

See the [workspace guide](docs/install.md#return-to-your-web-workspace) for sign-in, privacy and removal.

## Permissions and machine choices

- **Pairing authorizes your account.** A supported, clearly specified request from a paired browser or app can run immediately on your own devices. This includes app launches, opening HTTPS links, replacing clipboard text and adding supported reminders. A local coordinator dashboard still offers review for its own direct actions. Operating system permissions still apply.
- **Accounts** lets you add a separate account for each person. Other accounts start with no access. Choose **Share device** and grant specific actions. Requests from another account still need approval on the receiving machine. Revoking access leaves the owner’s devices paired. See [sharing](docs/sharing.md).
- **Machine pool** shows CPU, memory and storage readings where available. Other accounts with a grant see availability. Detailed readings stay in the owning account. Set a reserve for each resource. These thresholds guide suggestions and do not limit the operating system’s resource use.
- When a machine is near capacity, Luma can offer another permitted machine with room to spare. Review the request and choose where to send it, keep the original machine or discard it. The choice expires after two minutes. This also works for eligible single device commands in Agent mode. Named targets and saved destinations stay fixed.
- **Approve & run** on a suggested alternative approves just that request. Receiving suggested notes and timers this way requires [a separate setting](docs/install.md#permissions-and-approvals), off by default. **Send for review** keeps the approval step. A receiving client has one minute to claim an automatic request before manual review is required.
- **Apple Shortcuts** need individual approval. **Screen control** always needs separate consent on the Mac. Unverified model suggestions can require clarification or review.

## Chat and live checks

Open **Settings → Agent settings → Models by feature** to see which coordinator runs Chat, Agent, Notes and scheduled work. Luma discovers compatible software on each Mac, Windows or Linux coordinator. Choose providers separately and open another pool to use its coordinator. See [AI setup](docs/ai.md). Apple Intelligence is optional on supported Macs. Built-in commands and live checks work without a model.

Each chat runs on the coordinator, even after you close a web tab. Steer a running chat or stop unfinished work. Try `On my Mac, open Calendar then on my Windows PC, set a 5 minute timer`. Check each destination and start the plan. See [AI and background chats](docs/ai.md) for provider setup, pricing, retention and cancellation limits.

### Work in the chat

On the desktop dashboard or [signed-in portal](https://luma.kaikoh.io/workspace), the Luma mascot moves while Agent works. Reduced motion keeps it still. Replies can include headings, lists, tables and code blocks. Use **Copy code** to copy a snippet as text.

- **Preview** opens PDFs, images, video, audio, Markdown, text and data beside the conversation. Choose a local file or a file already shared on your account’s clipboard. Expand a preview, page through a PDF, read available text or search a small table. The preview is temporary and stays out of Agent prompts and chat history. To ask Agent about an eligible text file, explicitly add a copy through **Chat files**.
- For an eligible proposal, read its exact value and destination. **Approve once** releases just that action. **Take over** withdraws the pending action and pauses the turn while you do it. **Hand back to Agent** resumes work without claiming a machine receipt. **Steer** lets you revise the task. Actions already running may finish.
- The owner can select a Mac or Linux coordinator and ask `Check my tmux sessions`. The desktop dashboard and linked owner portal keep the counts in chat. Choose **Open sessions** to see a fresh list in **Advanced**. This check uses no model calls and leaves sessions untouched.
- For a live Luma Browser tab, use **Take over tab**. Work directly on that computer or request attended control for an eligible public page. End sharing before handing back. Keep logins and verification on the computer with sharing off.

## Workflows

- For **web navigation** on a Mac, try **Open Safari and go to Reddit**. Luma discovers installed Mac applications and HTTPS handlers. The selected model can resolve a named site. Check the destination whenever Luma asks for review. For a precise URL or when AI is off, try **Open Safari and go to https://www.reddit.com/**. A receipt confirms the browser accepted the link. It cannot prove the page finished loading.
- For **routines and schedules** on a Mac coordinator, try **Every weekday at 9 am, open Safari and go to Reddit then wait 10 minutes then open Calendar**. Choose **Review schedule**, inspect all steps and time, choose whether eligible actions on your devices should run automatically and choose **Create schedule**. A preview never starts a schedule. A plan is also saved in Goals. Use **Schedules** to edit, pause, resume, run immediately or remove a schedule. A completed action in chat can be scheduled again.
- Under **Appearance**, choose light, dark or system in Settings. Toggle the animated character independently.

[Accounts preview](docs/screens/accounts.png) · [Schedule preview](docs/screens/schedules.png) · [Dark appearance](docs/screens/evening.png)

## Clipboard history

**Clipboard** in the portal is read-only. It shows clips from enabled devices in your account. Your browser fetches attachments on demand and never monitors your clipboard. Use a direct connection for full uploads. The Windows app can also send text and retrieve shared items through Luma sync.

![Clipboard with an image, a shared text clip, an audio recording and a document](docs/screens/clipboard.png)

1. Check **Clipboard → Manage** on each desktop. New supported desktop pairings enable sync automatically. Check capture settings before copying sensitive material. Mac users can open Clipboard History in the menu bar or press **⌥ ⇧ V** when available.
2. Use **Add files**, drop files into Clipboard, or paste an image. Choose **Share text** for text. Mac **Paste file** imports the current picture or files from Finder. Under **Manage**, new text capture and automatic image and file capture have separate switches. Both are optional.
3. Search by contents of text clips, filename or format. With the search field focused, use the arrow keys to select, Return to copy or preview, and Shift Return to preview a file. Copy images as pixels, choose **Copy as file** on Mac to paste a file into Finder, or save with the download button. Browser support varies. Use **Save** for files a browser cannot put on the clipboard.
4. **Clipboard → Manage → Keep shared history** sets retention for the account. Choose **1 week**, **1 month**, **3 months** (90 days, the default) or **Unlimited**. A shorter period deletes older items. Unlimited removes the time limit. The coordinator stores up to 32 MiB per file and 256 MiB of attachments per account. Deleting a clip leaves copies already saved elsewhere intact.

**Copies from another device.** If [Apple Universal Clipboard](https://support.apple.com/en-us/102430) or [Windows sync](https://support.microsoft.com/en-us/windows/apps/using-the-clipboard) puts a new supported item on your computer’s active clipboard, Luma can pick it up with the same automatic capture settings. History shows the receiving computer as the source. Luma never imports the operating system’s history. Opening Luma’s history leaves your system clipboard alone until you choose **Copy**.

## What to try

- Open **Chats** to search retained conversation titles, filter for running, paused or waiting chats and resume a conversation. The local app and each web workspace keep separate histories.
- Use **⌘1–4** on Mac or **Ctrl+1–4** on other desktops for **Chats**, **Notes**, **Goals** and **Schedules** in sidebar order. In the web workspace, use **Alt+Shift+number** if the browser reserves a shortcut.
- In **Notes**, type `/` to add a checklist, table or date, import text, open AI writing tools or set up a recording. Backspace at the start of a formatted line clears its marker.

- **⌥ Space** toggles the Mac window when the shortcut is available. **⌘ K** starts a conversation. **⌘ ,** opens Settings.
- **Open Safari on my Mac**, **Set volume to 30%**, **Tile window left**, **On my Mac, open Reminders**, **On my Mac, open https://example.org**. If several devices match, use the destination picker. Window positioning requires Accessibility permission. A named Apple Shortcut can run multiple actions, so inspect it before approving.
- **Activity** shows running tasks, pending requests, open goals and recent receipts. The Mac menu bar badge counts pending requests. Open **Machine pool** to check your computers or **Accounts** to manage access.
- Under **Goals → New goal → Run actions in sequence**, enter one action per line. Try `Note Start focus block` followed by `Set a 25 minute timer`. Check the plan and press **Approve plan**. In the dashboard or portal, choose a compatible destination for each step before starting. The app waits for each receipt before advancing. Starting a timer completes its action immediately.
- **Plan actions with AI** on coordinators with AI enabled proposes editable commands. Try *Prepare for 20 minutes of focus. Open Notes, turn the volume down to 20% and start a timer.* Review the list for missing or incorrect actions before starting. Built-in commands work even when the model is off.
- **Write, review and revise with AI** turns a brief into a draft, critique and revision. Try *Write a warm invitation under 45 words for a Saturday picnic at 11. Ask everyone to bring water.* Use **Request changes** to revise a draft. Writing started from a paired app or portal stays in that goal on the coordinator. Check facts and quality before accepting.
- To **turn a clip into a brief**, select the sparkle icon on a text clip or note and edit the brief before sending it to the coordinator’s selected model.

## Control, routing and usage

- Use **Saved destinations** in Accounts or browser Settings to route one action type from this client to a named machine. Try “On Studio Mac, open Safari” for a one-off request. Only an account’s own devices and specifically granted actions are eligible.
- **Screen control** starts off. On the receiving desktop use **Accounts → This machine · Screen control** or **Linked pool · Screen control**. Mac shares its main display, Windows shares a supported foreground window and compatible [Wayland Linux desktops](docs/linux-screen.md) use the system picker. With **Ask each time**, the host approves up to five minutes. The Mac owner can grant **Full control** locally for one existing owner pairing. Trusting a web workspace includes every browser signed in to its account. **Allow app tasks** on Mac or Windows lets the owner’s selected Agent use ordinary controls in one foreground window. See the [control guide](docs/control.md) for supported actions and limits.
- **Usage** shows model tokens, API cost, account totals and up to 250 recent sessions. Select the meter in chat to see this conversation and its latest turn. The turn is already included in the chat total. Luma uses provider counts and Claude Code’s reported USD cost when available. It labels estimates based on message size or configured rates. Unknown costs are shown separately. A built-in command can use zero model calls. To save daily totals, choose a 7-day or 30-day range under **Daily activity** and [export a CSV](docs/agent.md#export-a-daily-usage-report). These figures track Luma conversations. They exclude hosting costs and the separate development log.
- [Control guide](docs/control.md) covers permissions, session expiry, chat-driven agent steps, direct links and limits.

## How Luma works

The coordinator keeps goals and receipts across restarts. A routine can run unattended when every action is eligible and every target belongs to the sender’s account. Eligible actions include notes, timers, app launches, volume, window positioning, maps and HTTPS navigation. Clipboard writes, reminders and Shortcuts require review in routines. Turn off **Run these steps without asking again** in the portal for step-by-step approval.

Unanswered requests expire after 24 hours. If an action starts and no receipt arrives for five minutes, Luma reports an uncertain result. Check the device before retrying. Stopping a plan withdraws pending work and leaves completed actions intact. A handoff means an app received the request. The app may still require your input.

**Wait** pauses a routine for up to 24 hours, including across restarts. Set a timer to get a notification and continue immediately. A repeating schedule can run every 5 to 10,080 minutes, daily, on weekdays or weekly. Local times use the saved time zone. Missed runs after sleep coalesce into one catch-up. Active or blocked work prevents overlap. Pausing or removing a schedule stops future launches. To stop an active run, use Goals. Each schedule keeps the last 12 runs.

In the desktop editor or [web Schedules panel](https://luma.kaikoh.io/workspace#schedules), select the time zone where the routine should run. The preview shows the first three planned slots for a repeating schedule and your local times if they differ. When a clock change repeats a start time, select the first or second occurrence. A missing start time requires another choice. Future calendar runs keep their original local time and shift forward across a missing hour. Intervals count elapsed minutes.

Choose **Skip next** on an active repeating schedule to omit its next slot. Review the date to skip and the following date before confirming. A skip leaves active work and approval settings alone. It survives a restart or a pause and resume. Changing the timing replaces the skip. If another session changes either slot during review, reopen the schedule to check the new dates.

On the coordinator dashboard or web portal, open **Schedules** to check the current step and its machine. **No future runs** means a one-time schedule has used its slot. Its task can still be waiting for approval or ready for review. Use **Open run** to go to the step that needs attention. History shows manual starts, late starts and the latest slot skipped while an earlier task was unfinished.

The built-in parser handles common commands first. The coordinator’s selected model can answer questions, draft text and propose supported actions. Luma validates proposed actions against the latest request and destination capabilities. Explicit English word limits such as “under 50 words” trigger up to three revision attempts. If a step cannot finish, Luma pauses for review. It cannot independently browse arbitrary websites, operate every interface, or verify every claim.

## Privacy and limits

- The Mac package includes native actions. Windows and Linux coordinators provide Luma notes and timers. Pair the Windows app separately for Windows actions. For screen sharing on a linked computer, use its **local dashboard** to join the upstream pool and opt in. Windows and Wayland screen support still needs testing on physical machines.

- The owner dashboard runs on the coordinator at loopback port 9043. Its private launch URL grants owner access. Keep it on that computer. Use the paired workspace for another browser.
- Direct apps connect over HTTPS on TCP port 9044 and verify the certificate fingerprint in the invitation. If an address changes, reconnect or issue a fresh invitation. Optional Tailscale browser access uses port 9443. Anyone your network allows to reach that port can fetch staged downloads. Account access requires an invitation.
- Luma sync encrypts messages between paired clients and the coordinator. The portal can see routing identifiers, network addresses, timing and message sizes. The coordinator can read your work. Keep its host account, private setup codes and device invitations secure. Check activity after a timeout before sending an action again.
- The coordinator stores up to 128 KiB of encrypted web chat history per pool link. When upgrading, the portal keeps older encrypted chats and pool access details until your coordinator verifies its copy, the link expires or you revoke it. The portal can derive your account key and serves the browser code. Trust the portal and identity provider with that access. Installed app chats stay separate. The portal retrieves eligible synced clips from the coordinator when you open Clipboard.
- **Sign out** ends only the current login. **Settings → Remove pool access for this account** revokes the selected link in every browser. If the coordinator was offline, remove the pairing under **Accounts** on that computer to clear its copy and check pending work.
- The coordinator keeps accounts, full requests, receipts, goals, notes and synced clips on disk. The computer’s administrator can read them. Default storage is `~/Library/Application Support/Luma` on macOS, `%LOCALAPPDATA%\Luma\Hub` on Windows and `$XDG_DATA_HOME/luma` or `~/.local/share/luma` on Linux. Keep the directory private and out of release packages.
- Granting actions to another account leaves your clipboard history private. Automatic desktop capture can include sensitive text and the entire contents of eligible copied files. Pause it before copying private material. Disabling sync hides existing history. Delete clips to remove them from synced history. Saved copies, requests, notes or goals may retain the content.
- Clearing local history removes the chat list and finished local receipts. Notes, timers, clips and goals have separate controls. Unpair a lost installation under **Accounts**. Its goals and schedules are removed from the coordinator. Local notes may remain on the device.

## Build and test

Use Node.js 22.18 or newer. From this folder, `npm ci` installs locked dependencies. For the browser-only development server, run `npm start` and open the private URL printed in your terminal. Stop any other local coordinator using port 9043 first. The Mac’s native controls require the Swift helpers. See [portable coordinator packaging](scripts/package-coordinator.md) for Windows and Linux.

```sh
npm ci
npm test
npm run test:ui
npm ci --prefix site --include=dev --ignore-scripts
npm --prefix site run build
node --test site/*.test.js
npm run test:portal
./mac/build.sh --bundle
./mac/test.sh --web
node tests/navigation-smoke.js
node tests/model-smoke.js
LUMA_TAILSCALE_SMOKE=1 node tests/tailscale-smoke.js
(cd windows && ./build-mac.sh --test)
```

The browser suite uses a local Chrome installation or Playwright Chromium. If necessary run `npx playwright install chromium` first. The packaged Mac app uses the first standalone Node.js binary on PATH or a path selected with `LUMA_NODE`. Use the individual platform guides for build prerequisites.

[Design exploration](docs/brainstorm.md) · [Device protocol](docs/protocol.md) · [Verification](docs/verification.md)

## License

Luma is available under the [MIT License](LICENSE). Keep the copyright and permission notice when redistributing it. Bundled dependencies, fonts, icons and runtimes retain their own licenses. The license covers the software. Hosted accounts and external services remain subject to their own access rules.

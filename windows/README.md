# Luma for Windows

Extract the entire Windows x64 ZIP to a folder you trust, then open **Luma.exe**. The unsigned client includes its .NET runtime.

## Start a coordinator on this PC

In the full Windows package, choose **Start coordinator** on the connection screen or under **Settings**. This requires a `coordinator` folder beside `Luma.exe`. The smaller client-only ZIP can join an existing coordinator. Keep them together. Starting uses the bundled Node runtime and opens the private dashboard in your browser. If a coordinator is already running, this button reopens its dashboard. Use **Open dashboard** to return to it.

Manage accounts, pair devices and review connections from that dashboard. Closing the native client leaves the coordinator running. Starting a coordinator leaves any existing Windows pairing unchanged. To receive requests in the native app, pair it using the steps below.


## What pairing allows

Choose **Review PC access** before pairing or **Settings → PC access** later. Use a regular Windows account. If Windows blocks an action, skip it or try another app window. To keep your clipboard private, uncheck **Sync clipboard with my account** before connecting. To share manually later, choose **Clipboard → Enable sync** and leave automatic sharing off. Opening Luma links from other apps is optional and starts off.

To use AI on this PC, follow the [AI setup steps](../docs/install.md#discover-ai-on-this-computer) or use the [setup prompt](../docs/install.md#ask-an-ai-assistant-for-help).

Pair only with a trusted coordinator and account. While Luma is open, devices and signed-in browsers paired to **your account** can send supported commands that run without another prompt. This includes opening HTTPS links and writing text to the clipboard. The operating system may ask for permission. Requests from a different account always require your review.

Luma checks the destination and action when claiming a request. Automatic authorization lasts one minute. Expired requests need manual review. Eligible routines can run unattended after you start or schedule them. Clipboard writes, reminders and Apple Shortcuts are excluded from unattended routines. A screen session always requires separate local consent.

## Share a Windows document window

1. Use the full Windows package. Start its coordinator and keep the local dashboard open. Allow requests only from trusted accounts. A PC linked through its local dashboard can also allow screen requests from its linked pool.
2. Open the document on the main display. Supported windows include standard installations of Notepad, Paint, WordPad, Word, Excel and PowerPoint. Close private documents and notifications. Anything visible over the shared area can appear in the preview.
3. Review the requester and permissions in the dashboard. In the Windows prompt, check the device and account, choose the window yourself and choose **Share & allow control**. Choose **Decline** if anything is unexpected.
4. Stay at the PC and keep that window in front. Use **Stop sharing** in the red banner at any time. Changing windows, locking the desktop, covering Stop or losing the connection ends sharing. Sharing continues while both sides stay connected. Every new session needs another local decision.

**Keep this PC and display awake while sharing** is off by default. Select it in the Windows prompt before you approve. Only the person at the PC can choose it. The monitor may light up and use more power. The banner shows whether Windows accepted the [temporary power request](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setthreadexecutionstate). It ends with this session. Windows lock and power policies still apply. A disconnected or physically switched-off monitor may need local attention.

The viewer can click, scroll, send navigation keys and type plain text in supported fields. Never enter secrets during a session. Luma uses [Windows UI Automation](https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.automationelement.ispasswordproperty) to check focused controls. If Windows reports protected input or Luma cannot verify the window, sharing stops. Luma excludes elevated windows, browsers, command shells and system dialogs.

Reviewed Agent steps are optional. **Allow app tasks** separately permits the Agent to choose from a small set of visible English formatting and view controls. Their labels, state and the app name can go to the selected provider. The owner can also share window screenshots for an individual task. A control must still match when pressed. Windows does not offer named-button commands in chat. The helper communicates only with the local coordinator over temporary pipes. It does not save frames or remember consent.

## Pair directly

1. Make sure this PC can reach the coordinator over a private network or Tailscale. For Tailscale, select the coordinator’s Tailscale IPv4 address (100.64.0.0 through 100.127.255.255) when creating the invitation.
2. On the coordinator’s dashboard choose **Pair device** and select the correct account. Give each person a separate account. Copy their one-use link and transfer it privately to the PC within five minutes. Treat this link as confidential.
3. Enter the PC’s name, paste the link and click **Connect to coordinator**. The client checks the coordinator’s certificate against the link before transmitting the pairing code. The Windows user account protects the pairing and local notes through [DPAPI](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata).
4. Use the device menu to choose a target. Requests to this PC appear under **Companion**. For requests awaiting review, check the complete argument and choose **Run on PC** or **Decline**. Closing the app pauses polling and stops local timers. Minimizing keeps it available.

## Pair for encrypted cloud tasks

For a cloud pairing, paste the coordinator’s cloud task invitation into the same connection screen. Confirm **Use encrypted cloud tasks?** only for a coordinator you trust. Luma sends tasks, results and resource readings through the self-hosted [Luma portal](https://luma.kaikoh.io). The relay can see your routing ID, network address, timing and message sizes. Signing in to the portal alone grants no device access. Keep the entire invitation private.

Luma uses normal HTTPS validation plus AES-256-GCM to encrypt requests and replies between this PC and its coordinator. Keep both connected. This PC checks for work about every eight seconds while you’re using Luma or waiting for a request. The check slows to about every 25 seconds in the background or after a minute without input. Cloud checks include an available resource reading in the same encrypted request. Disconnecting stops those checks. If a request times out, check **History** on the coordinator before sending again. The client-only connection does not start screen sharing. Use the full coordinator dashboard for supervised sessions. An explicit **Copy** request can still ask this PC to write text.

## Optional screen links

Put `Luma.exe` in its permanent folder. From the connection screen or sidebar, open **Settings → Enable links** and confirm. This lets [Windows open links](https://learn.microsoft.com/en-us/previous-versions/windows/internet-explorer/ie-developer/platform-apis/aa767914(v=vs.85)) with this copy of Luma for your Windows account. Links start off. Luma leaves another app’s registration untouched. Choose **Disable links** before moving or removing this executable.

| Link | Destination |
| --- | --- |
| `luma://open/home` | Companion and pending requests |
| `luma://open/chats` | Chats for the current pairing |
| `luma://open/goals` | Goals |
| `luma://open/usage` | Usage |
| `luma://open/schedules` | Schedules |
| `luma://open/clipboard` | Clipboard with the current sync preferences |
| `luma://open/notes` | Notes |
| `luma://open/accounts` or `luma://open/devices` | Account & sharing |
| `luma://open/pool` | This PC’s resources in Account & sharing |
| `luma://open/settings` | Screen links and local coordinator settings |
| `luma://open/pair` | Connect to coordinator, or Account & sharing if already paired |

Use the exact links above. Luma ignores extra arguments, parameters, fragments and unknown paths. A link opens a screen and never sends a request, approves an action, disconnects a PC or changes a setting. Keep pairing links private and paste them only into **Connect to coordinator**. Until connected, links other than Settings leave the pairing screen open.

## Account & sharing

Open **Account & sharing** to check your account, this PC’s name, the network type and the current grants. Use **Share…** next to another account, select the actions that person may request, then choose **Share this PC**. Use **Manage** to replace those permissions or **Revoke** to stop sharing. A permission allows a request only. Each action still needs your approval on the PC.

Shared targets show their account and device names. Choose **Select** on a device shared with you or use the device menu. The info button shows the permitted actions. Incoming requests identify the sender’s account and device, even for one-way sharing. If the selected device disappears, choose a new destination before sending. The picker marks the **Coordinator** when available. The latest action receipt appears at the top of Companion. Scroll inside the result to read longer responses.

## Machine choices

When the destination is near a resource limit and an alternative is available, Luma holds the request in **Companion**. Review the summary and current machine names, then choose **Keep** for the original, **Switch** for the alternative or **Discard**. The choice expires after two minutes. Switching to a shared device asks for confirmation because its owner can read the request. Luma rechecks availability before sending. The receiving device still reviews the action. Your selected device stays the same for the next request.

### Approve & run

On an eligible alternative under your own account, choose **Approve & run** and confirm to approve this request immediately. **Switch** still sends it for review. To receive these approvals on this PC, open **Account & sharing → Approved notes and timers → Turn on**. This setting starts off for every pairing.

With this setting on, another device or linked browser in your account can explicitly approve a Luma note or timer for this PC. The coordinator gives that approval a short expiry. This setting applies only when Luma suggests this PC as an alternative. Turn the setting off at any time. Luma records each automatic attempt with your protected pairing and does not retry a failed execution.

## Resource reporting

Luma reports CPU count and utilization, total and available physical memory, and total and available system disk space. Direct connections report about every ten seconds. Cloud connections include the readings with each state check. Windows provides aggregate [CPU counters](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getsystemtimes) and [physical memory statistics](https://learn.microsoft.com/en-us/windows/win32/api/sysinfoapi/ns-sysinfoapi-memorystatusex). The first reading omits CPU utilization until a second sample is available. A missing reading never blocks a request or approval.

See the latest readings in **Account & sharing**. Reports go to the paired coordinator and contain no process list, disk names, paths or hardware identifiers. Accounts with action access can see availability. Detailed readings stay within the owning account. Close or disconnect the native client to stop reporting.

The PC’s local notes are visible to anyone using Luma in that Windows profile. Allowing another person to request clipboard writes never grants access to your clipboard history.

## Try it

| Request | Result on this PC |
|---|---|
| Open Notepad | Asks Windows to launch an installed app. Also supports Calculator, Paint, Explorer, Edge and Settings. |
| Tile window left | Moves the top regular window behind Luma. Also supports right, center and maximize. Some windows have size or permission restrictions. |
| Note buy tea | Saves the text in local Luma Notes. |
| Set a 10 minute timer | Rings a local timer while Luma is running. |
| Copy Friday at noon | Replaces the Windows clipboard with that text. |
| Open https://example.org | Hands an HTTPS link to the default browser. |
| Map Raffles Place | Sends the place name to Bing Maps in the browser. |

## Agent tasks

Owner chats use the configured agent automatically. Check the destination and provider before sending. External providers may charge for work. **Steer** revises the current task. If the provider disconnects mid-draft, reconnect before sending.

## Stop, steer, pause and continue

When a compatible coordinator is still working, **Companion** shows the current device and progress. Choose **Stop** or press **Esc** to interrupt this request and cancel pending work. If a dialog or picker is open, Escape leaves the task running. Actions already running on a machine may still finish. Review their receipts before sending another request.

For a correction, select the destination and choose **Steer…**. Edit the instructions, check the device and AI provider, then choose **Steer and send**. The coordinator stops the earlier turn if it is still active and uses the recent conversation as context. **Back** keeps the earlier request running.

**Pause** appears for the owner while Agent has verified work and can safely pause between steps. The checkpoint can close as another step starts. If that happens, check the latest progress. **Stop** ends the task without making a checkpoint.

Choose **Continue…** on an eligible paused or interrupted turn. Check the chat, original task when available, original machine and current Agent provider. Edit the follow-up, then choose **Continue task**. This starts a new turn using verified work held by the coordinator. Your composer draft, mode and selected device stay unchanged. An external provider may receive the earlier task and results and charge for further work.

The original machine must be online and available to your account. If permissions change or a response is lost, check the latest status. Windows never sends a follow-up again automatically.

You can navigate away or reopen Luma. The coordinator keeps working and the client checks for the latest result without repeating your request. Keep Luma open to receive actions on this PC. **Chats** lists conversations the coordinator still retains for this pairing, with active work first. Opening a chat restores its latest result or progress. Older coordinators support ordinary requests.

Press **Ctrl+Shift+H** to return to the **Companion** home screen. While the main Luma window is active, use **Ctrl+1** for Chats, **Ctrl+2** for Notes, **Ctrl+3** for Goals and **Ctrl+4** for Schedules. **Ctrl+5** through **Ctrl+9** open Clipboard, Companion, Usage, Account & sharing and Settings in sidebar order.

Press **Ctrl+R** to refresh the current page while keeping your chat and clipboard drafts. Refresh reads the latest information without resending a request or starting a device action. The shortcut is inactive during pairing, dialogs and other operations.

## Usage

Luma is free. No extra subscription. Your provider’s rates and limits still apply.

**This chat** shows which machine and provider handled the work. When another machine supplies the AI, its name follows **via**. Settings marked **configured** reflect the selection made for that run. Recent delegated tasks are listed separately from this chat and included once in your account total.

Choose **Details** on the Agent card to review the current turn. You can use Tab and Space to expand and collapse the breakdown. Model calls, time, tokens and costs update as the coordinator reports them. Cached tokens are already part of input. Missing prices appear as unknown or as a partial total. Older coordinators may omit this breakdown.

Open **Usage** in the sidebar to see this chat, its latest Chat or Agent turn, account totals and up to 250 recent sessions. Requests count even when a command needs no AI. Usage shows measured counts when the provider reports them. The ≈ symbol marks estimates. Missing reports leave the token total partial or unavailable. Provider-reported costs are included in the totals. Other external calls use the coordinator’s configured rates in USD when available. Unknown pricing appears as **Unknown**, or **+ unknown** beside a known subtotal. Check the provider’s bill for actual charges.

Check the provider shown in the composer before sending. When **External AI** appears, the coordinator may send prompts, writing briefs and related context to the selected service. This can incur charges. The coordinator owner chooses the service. Local models run on the coordinator without per-token API fees.

Switching targets keeps the same chat. Choose **New chat** in Chats or Usage to start a fresh count while keeping your draft and activity. The current chat ID stays with the Windows-protected pairing across app restarts. Pairing again starts a new chat. Account totals stay on the coordinator.

## Goals

Select a device, open **Goals**, then choose **New routine**. Enter up to eight commands, one per line. **Preview plan** saves the proposed steps for inspection. Choose **Start** to request the first action. Each step waits for a receipt before advancing. When this PC is the target, **Requests** opens the pending action in Companion. If a step is blocked, check what happened before retrying. A lost receipt can mean that an action already happened.

**Writing goal** is available when the coordinator has a model enabled. The selected model drafts, checks and revises the piece. Read the stages, copy the final text with **Copy draft** and choose **Accept** when satisfied. The draft stays with this goal on the coordinator. Stopping a goal leaves completed actions intact. Removing a goal deletes its saved draft.

## Schedules

Open a goal in preview, ready for review or complete, then choose **Schedule…**. You can also open **Schedules** and choose **New schedule**. Select a template, first run and cadence. Review the displayed steps and destination before confirming. The schedule copies the template.

Choose once, daily, weekdays, weekly or an interval of 5 to 10,080 minutes. The date and time use the displayed time zone. Windows converts the PC’s zone to its IANA identifier, with UTC shown if conversion is unavailable. Choose a time outside duplicated or missing daylight saving hours.

Keep the coordinator running. Writing starts automatically. Keep Luma open on receiving devices for automatic runs. **Run now** creates a separate goal. Open **Last run** for progress and results. Resolve active or blocked runs before starting another. **Pause** and **Remove** affect future runs. Existing runs can continue.

## Clipboard and storage

New pairings start with **Sync clipboard with my account** checked. While Luma runs, new text goes to your account on the coordinator. Direct connections also share new images and eligible files. Uncheck this option before connecting to keep sharing off. Existing pairings keep their sync setting and start with automatic sharing off if they have no saved preferences.

On an encrypted cloud connection, open **Clipboard** to fetch history. Text sharing, history settings and deleting items use the same encrypted connection. Downloads start only when you ask. Luma checks the file ID, order and length of each encrypted chunk and verifies the full SHA-256 digest before preview, copy or save. To upload media or other files from this PC, use a direct connection. Older coordinators without encrypted clipboard support leave clipboard sync unavailable until updated.

**Clipboard** shows the latest 50 items. Choose **Older** for the next page and **Latest** to return. On current coordinators, **Keep history for** applies to every device in the account. Choose 7, 30 or 90 days (the default), or **Unlimited** for no time limit. Shortening the period can delete older entries immediately, so Luma asks first. Deleting an entry removes it throughout your account. **Disable sync** stops automatic sharing on this PC and hides its history without deleting the coordinator’s copies. Re-enabling sync starts in manual mode.

On direct connections, choose **From clipboard…** to confirm a copied image, one file from Explorer or a text selection. **Choose file…** lets you pick a single local file directly. The coordinator keeps up to 256 MiB per account, with a maximum of 32 MiB per attachment.

- **Preview image** downloads a PNG or JPEG on demand. Use **Copy image** to paste the bitmap into another app. Images are limited to 16 megapixels and 8,192 pixels per side for native decoding.
- **Copy file** puts the file itself on your clipboard. Paste into Explorer to keep it. This also preserves animated images, audio and video in their original formats. The local cache under %LOCALAPPDATA%\Luma\ClipCache is checked on startup and old copies are eligible for cleanup after one day.
- **Save…** writes a new file without opening it or replacing an existing file. Use a local folder. Luma excludes offline files, linked paths and network shares. Deleting an item from shared history leaves previous downloads intact.

**Auto-text** and **Auto-media** can be stopped separately. Luma remembers these choices with the protected pairing on this PC. It skips the current clipboard on startup, reconnect and when monitoring options change. Auto-media watches for new copied bitmaps and single local photos, audio, video or PDFs copied in File Explorer from common personal folders. Auto-text watches for newly copied plain text of up to 1,800 UTF-16 units, including while minimized.

Automatic sharing includes eligible copies from other devices when Windows sync puts them on this PC’s **active clipboard**. Luma reads items stored only in Windows clipboard history when you copy them to the active clipboard. Items received in Luma history stay there until you choose to copy them.

Luma respects Windows exclusion markers and skips selected password manager sources and common private patterns. Filters can miss sensitive data. **Stop automatic sharing before copying anything private**, including on other devices that sync their clipboard with this PC.

Session and note files live under `%LOCALAPPDATA%\Luma`. Disconnecting clears the saved session. Notes remain on the PC. Removing a pairing on the coordinator invalidates its session and removes its goals. If you forget the connection while offline, remove the old device on the coordinator too.

## Build and test from source

Use the .NET 10 SDK and run `dotnet publish Luma.Windows.csproj -c Release -o build/release` in the Windows source folder. The project targets [self-contained single-file deployment](https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview) for Windows x64. On an Apple Silicon Mac, `./build-mac.sh` can fetch and verify a local SDK, then publish the client executable and client-only ZIP under `build/`.

With the repository’s Node dependencies installed, `./build-mac.sh --test` builds and runs the protocol test on an Apple Silicon Mac. With an existing SDK, run `node tests/smoke.mjs` from the Windows source folder on the Mac. The test connects the actual C# network client to an isolated local coordinator, uses a deterministic writing stub, and supplies a dry-run action callback. It exercises the bundled launcher arguments, synthetic resource reporting, machine choices under changing load, opt-in execution and replay protection, screen link routing, malformed inputs, registration ownership and command quoting, Tailscale invitation boundaries, two accounts, permission changes, account-isolated clipboard history, Unicode attachment names, binary transfer, image size validation, deletion, shared approvals, goals, daylight saving validation, schedule controls, background chat, stopping and steering, restart recovery and unpairing. It uses loopback for direct transport. An in-memory HTTP fixture checks encrypted requests against Node, including tamper detection, request binding and response limits. No live cloud relay or Tailscale connection is required. The Windows UI and operating-system integrations require a Windows machine for live verification.

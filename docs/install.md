# Install Luma v0.6.37

Choose a Mac, Windows PC or Linux computer as your **coordinator**. It keeps account permissions, routes requests and stores results. Keep it awake with Luma running while you use the other devices. You can start with just that computer.

[Public release](https://github.com/kaikoh95/luma/releases/tag/v0.6.37) · [Checksum list](https://github.com/kaikoh95/luma/releases/download/v0.6.37/SHA256SUMS) · [Web workspace](https://luma.kaikoh.io/workspace) · [AI installation prompt](#ask-an-ai-assistant-for-help)

## Choose your package

Download the matching named asset from the release. **Verify it before extracting or opening it.** Public downloads work without signing in or connecting to a VPN.

| Computer | Download | Requirements |
| --- | --- | --- |
| [Mac](../mac/README.md) | [Luma-macOS-arm64.dmg](https://github.com/kaikoh95/luma/releases/download/v0.6.37/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/luma/releases/download/v0.6.37/Luma-macOS-arm64.zip) | Apple silicon, macOS 14 or later |
| [Windows](../windows/README.md) | [Luma-Windows-x64.zip](https://github.com/kaikoh95/luma/releases/download/v0.6.37/Luma-Windows-x64.zip) | Windows x64 |
| Linux x64 | [Luma-Linux-x64.tar.gz](https://github.com/kaikoh95/luma/releases/download/v0.6.37/Luma-Linux-x64.tar.gz) | Desktop Linux, `uname -m` returns `x86_64` |
| Linux arm64 | [Luma-Linux-arm64.tar.gz](https://github.com/kaikoh95/luma/releases/download/v0.6.37/Luma-Linux-arm64.tar.gz) | Desktop Linux, `uname -m` returns `aarch64` |

Linux packages need kernel 4.18+, glibc 2.28+ and `xdg-open` for automatic browser launch. Desktop packages include their runtimes. The [local build guide](../README.md#build-and-test) covers building from source.

## Return to your web workspace

After you [link a pool once](#encrypted-luma-sync-across-networks), open the [workspace](https://luma.kaikoh.io/workspace) in any browser and sign in with the same verified account. Select a pool at the top, then choose an authorized machine under **Run on**. You can continue a conversation from **Recent chats** without another invitation. Direct Google sign-in and a Supabase login with the same email are separate identities.

Bookmark [Activity](https://luma.kaikoh.io/workspace#activity), [Usage](https://luma.kaikoh.io/workspace#usage), or [Schedules](https://luma.kaikoh.io/workspace#schedules) to open a specific panel. After sign-in, Luma returns to the selected panel in an accessible pool. These links do not select a machine, send a prompt or grant access. Check the selected pool before you start a task.

Try these steps in the sidebar. On a narrow screen, open the sidebar with the button in the top bar.

1. Check **Machine pool** for online devices and the actions they accept. Pick your own machine in **Companion**. Ask `What model are you using?` or `Show CPU usage`. Use **New chat** to start another conversation. A supported request such as `Note buy tea` can run immediately on your machine. Look for its result in **Activity**.
2. In **Goals → New goal**, enter a prompt. Add saved instructions from **Workflows** if useful. Review the machine and provider, then choose **Start goal**. Open the chat to follow progress.
3. In **Schedules → New schedule**, enter the prompt, check the time zone, first run and repeat frequency and choose **Create schedule**. Each occurrence gets a fresh chat. Keep the coordinator online.
4. Open **Clipboard** to [read synced items](#use-clipboard-across-devices). **Notes & timers** lets the owner manage notes and timers stored on the coordinator. It leaves local phone and PC notes alone.
5. **Usage** shows model calls, estimated or reported tokens and estimated API costs. Use **Settings → Action destinations** to pin an action to a machine. If that machine becomes unavailable, Luma pauses the request until you fix the connection or change the pin.

If an older browser has a saved pairing, open the workspace there and choose **Link existing pool to my account**. This makes the pool available everywhere you sign in with that account. If the old pairing expired, request a new web invitation.

| What you want | What to do |
| --- | --- |
| End this login | Choose **Sign out**. Other logins, linked pools and chats remain. |
| Delete one conversation | Open it in **Recent chats**, then choose **Settings → Delete current chat**. It disappears across browsers. Machine activity and usage remain. |
| Remove a pool everywhere | Choose **Settings → Remove pool access for this account**. This revokes the link across browsers. If the computer is offline, remove the pairing on the coordinator too and check pending work, goals and schedules. |

The owner can also revoke the workspace under **Accounts** on the coordinator. Removing a pool leaves installed apps, other pool links and completed work on machines intact.

## Verify the download

For the Mac DMG and [app icons](https://github.com/kaikoh95/luma/releases/download/v0.6.37/Luma-App-Icons.zip), save [Luma-Extras-SHA256SUMS](https://github.com/kaikoh95/luma/releases/download/v0.6.37/Luma-Extras-SHA256SUMS). For all other packages, save [SHA256SUMS](https://github.com/kaikoh95/luma/releases/download/v0.6.37/SHA256SUMS) from the same release. In the folder containing the package, run the command for your system. Substitute the exact downloaded filename where needed.

**macOS**

```sh
shasum -a 256 Luma-macOS-arm64.dmg
```

**Windows PowerShell**

```powershell
Get-FileHash -Algorithm SHA256 .\Luma-Windows-x64.zip
```

**Linux**

```sh
sha256sum Luma-Linux-x64.tar.gz
```


## Start your coordinator

- **Mac** — Open the DMG, drag Luma to Applications and eject the image. If using the ZIP, unpack it first and move the app to Applications. Open Luma from Applications. Its desktop window appears in the Dock and app switcher. Closing the window keeps the coordinator running. Click the Dock icon to reopen it. Choose **File → Open Web Dashboard** for the owner dashboard. Quitting Luma stops the coordinator.
- **Windows** — Extract the whole ZIP to a folder in your Windows profile. Keep `coordinator` beside `Luma.exe`. Open `Luma.exe` and choose **Start coordinator** on the connection screen or in Settings. A browser opens the owner dashboard. Hosting and native app pairing are separate. To use Windows app launches, window positioning or the Windows clipboard, also pair the Windows app with your chosen coordinator.
- **Linux** — Extract the archive into your home directory. Open its `Luma-Linux-x64` or `Luma-Linux-arm64` folder in a terminal. Run `./Luma.sh` as your usual user. Keep the terminal open while hosting. If the dashboard does not open, check your default browser and run the launcher again. Press **Ctrl+C** in that terminal to stop hosting.

Keep the private owner dashboard URL on this computer. It can authorize local actions. To test the setup, open **Machine pool → Set up pool**, name this machine and save. Select it in the composer, send `Note first test`, and approve the text. Look in **Notes** for the result.

## Discover AI on this computer

Open **Settings → Agent settings** on your coordinator. The setup panel checks this computer when it opens. Expand **On this computer** to see results or select **Scan this computer** to refresh them. This inventory belongs to the coordinator. The web portal and other clients can use the configured Agent through their authorized pairing.

- Review compatible desktop apps, model servers and command-line tools. A detected installation may still require sign-in, a local model or an update. A supported native agent asks for additional consent before using its CLI account. Availability depends on the coordinator.
- Start the local server for your chosen model, then scan again. Luma checks the standard local model lists for Ollama, LM Studio and llama.cpp. Start or load the intended model in that service if its list is empty. A service running on your computer may forward prompts to a remote provider.
- Choose a model for Agent, review its built-in tools and possible charges, then save. Confirm the provider shown beside the composer before sending a task. See [Agent setup](agent.md) for details. Ordinary chat has a separate model selection.

## Choose a local model

On a new coordinator, Chat starts with **Built-in commands**. You can pair devices and check live readings immediately. Apple Intelligence is an optional choice on supported Macs. A model already selected for Agent stays separate. Open **Agent settings → Models by feature** on the coordinator or its owner portal to choose a discovered Chat provider. Use **Writing tools** inside Notes for a separate preference.

To use an existing local Ollama installation on a Mac, Windows or Linux coordinator, start Ollama there with a model already installed. Open the coordinator’s **Settings → AI provider → On this computer**, choose **Refresh list**, select a model, enable AI and choose **Save settings**. The choice applies to every client using that coordinator. Luma checks the local service at `127.0.0.1` on port `11434`. It does not download models. If the service or selected model is unavailable, choose the default in Settings.

Ask `What model are you using?` in **Companion** to verify the selection. Try `Give me three ideas for a picnic lunch` to test conversational replies. Verify generated facts and read each proposed action before starting an AI plan. Local models have no per-call API charge. **Usage** uses reported token counts when available and marks estimates.

To connect **GPT, Claude, Gemini, Grok or another Ollama endpoint**, open **Settings → AI provider** on the coordinator. Read [AI and background chats](ai.md) for exact setup, costs, privacy and examples. The web workspace follows that selection. It never needs an API key in chat.

In Chat or Agent, the pool owner can select the Mac or Linux coordinator and ask `Check my tmux sessions`. This read-only check uses no model call. In the coordinator dashboard or linked owner portal, choose **Open sessions** to see the list in **Advanced**. Chat keeps the counts and cannot type into a pane.

### Attach to an existing tmux session

Use the Luma Mac app or Linux launcher on the machine hosting tmux. Install tmux 3.4 or later and use its default server under the same user as Luma. Windows cannot host tmux in Luma.

1. In the coordinator dashboard or linked owner portal, open **Advanced** and choose a machine on your owner account. The coordinator’s list loads directly. A linked desktop needs an approved screen session for its list. Choose **Refresh** to check again.
2. To attach locally, end any screen session first. For remote access, choose **Request access**. If the portal shows **Choose in chat**, select that machine in chat and return to **Advanced**. The person at the computer must select **Allow tmux attachment** when approving screen sharing. A linked web workspace with **Full control** on a Mac coordinator can receive this access automatically. Finish Agent screen work before attaching.
3. Choose **Attach** beside the session. The active pane appears inside Luma, even if it was off screen on the host. Large panes may be clipped. Only the person using Luma can send terminal input through this view. Agent screen actions are blocked while attached.
4. Focus the output to type directly. On a touchscreen, choose **Keyboard** for letters, symbols, arrows and function keys. Tap **Ctrl**, **Shift** or **Option** (Alt on Linux) once, then the next key. Tap a modifier again to cancel it. Use **Device keyboard** for your own input language. The on-screen **Tab** sends Tab while physical Tab moves focus. Enter or Return can run a command. Avoid passwords, keys and codes.
5. Choose **Detach** before leaving. It disconnects only Luma’s client and leaves the session and other clients running. Navigating away hides the pane and may leave it attached. Ending remote sharing also disconnects Luma’s remote client.

The on-screen keyboard starts with the attached computer’s layout. To change the labels for this attachment, select Mac, Windows or Linux. A Windows layout is also available for people using a Linux terminal from Windows. System shortcuts stay on your device. You can paste up to 512 UTF-8 bytes without line breaks. If the pane changes or input is interrupted, check the output and refresh before typing again. Unconfirmed keys are never retried automatically.

### Set up full control on Mac

In the desktop app, open **Accounts → Screen control → Set up full control**. Alternatively choose **Luma → Mac permissions** and select the pairing under **Full control**. Enable Accessibility and Screen Recording for the installed app. Return to Luma to check the helper, then choose **Confirm with macOS**. If you have an older copy listed in Settings, use **Show this copy in Finder** to locate the installed update and reopen Luma after updating the permission.

Selecting **Web workspace** grants access from every browser signed in to that linked account. Agent steps require a separate choice. **Require approval** removes the grant. **Stop Sharing** ends the current session.

## Connect another device

Choose one connection method for each installation. **A new portal account starts with no machine access.** Use a separate coordinator account for each person. Pair each installed app separately. A hosted web workspace needs one invitation per pool link. Only link to a coordinator whose administrator you trust.

### Direct Wi-Fi

1. Put the coordinator and the receiving device on the same trusted private network. On the coordinator choose **Accounts → Pair device** for the intended account.
2. Select a reachable private IPv4 address under **Direct connection** and choose **Create pairing code**. Issue one invitation at a time.
3. Within five minutes, scan the code or paste the invitation directly into the receiving app. Keep the entire link private. The installed client verifies the coordinator’s certificate against the invitation.
4. Confirm the account and machine names at both ends. Open the receiving app and send `Set a 5 minute timer` from another device. Check the selected machine and receipt. Approve the request there if it came from another account.

Direct pairing supports shared clipboard history and files. Check **Clipboard** sync on each participating device in the same account. Start with a short text clip, then try a photo. A device grant to someone else leaves this history private.

### Use your own domain

You can [run the web portal on your own Mac](self-hosting.md). The guide uses a Cloudflare Tunnel to reach only a private portal socket on that Mac. Build clients for the same hostname and use that domain for the steps below. Direct pairing works without any portal.

### Encrypted Luma sync across networks

Luma sync works without Tailscale. The coordinator and participating clients need internet access. The coordinator reads tasks and controls access. Use v0.6.37 on the coordinator and receiving devices for the current workspace and automatic execution features.

1. **Your computer.** In the desktop dashboard choose **Sign in**. Check the account and compare the code in your browser. The computer appears under **Signed-in computers**. Choose **Pair this workspace** on the computer and confirm in the browser to use its machines. Already paired through a setup code? Sign in on the computer with the same verified account to keep the existing link. For manual setup use **Connect coordinator** in the [web workspace](https://luma.kaikoh.io/workspace) and **Use a one-time coordinator code** in the app.
2. **Another person.** On the coordinator open **Accounts → Add pool member**. Use **Pair device** on that member’s row. Choose **Pair web workspace** and send them the one-use link privately. The first verified account to redeem it claims the link. They sign in to their own workspace and choose **Link pool**. Use **Share device** to grant only the machines and actions you intend. A member can also pair an installed app with a separate **Pair app** invitation. Keep owner invitations for yourself.
3. **Link the pool.** For an app invitation, paste it into the receiving app. For a web invitation, sign in as the intended user, paste it under **Link a machine pool to your account** and choose **Link pool**. To add another pool, use **Settings → Link another pool** with its own invitation.
4. **Verify access.** Check the pool, account, machine and allowed requests. Other accounts’ machines stay private until the owner shares specific actions. A browser sends requests and reads results. Only installed machines receive actions.

Setup codes and invitations expire after five minutes. Pool links remain paired until removed or disconnected. Update both the portal and coordinator before an old link expires. [Sign in on another browser](#return-to-your-web-workspace) to use your linked pools. **Disconnect sync** on the coordinator removes its sync clients and their pending work, goals and schedules. Direct pairings stay connected.

Keep the coordinator online. It stores encrypted pool access and recent web conversations, up to 128 KiB of encoded chat history per linked pool across all its threads. Older messages drop off first. The portal relays these records in memory and keeps account, routing and permission records. Old encrypted copies are removed after confirmed migration, expiry or revocation. The portal can derive your account key when you sign in, so use a portal and identity provider you trust. Installed app chats stay separate. The portal fetches eligible synced clips from the coordinator when you open Clipboard.

Native apps paired with Luma sync can send tasks, including explicit `Copy welcome home` actions. Use direct pairing for file uploads. The Windows client can send text and retrieve shared items over Luma sync. The hosted workspace can [read eligible clips](#use-clipboard-across-devices). A paired encrypted web workspace can request a supervised session on an eligible Mac coordinator. See [permissions and approvals](#permissions-and-approvals). Hosting your own portal deployment is covered in [self-hosting](self-hosting.md).

### Optional Tailscale

Use [Tailscale](tailscale.md) when you want a direct private connection across networks, such as file sync away from home. It is optional for local Wi-Fi, public downloads and encrypted Luma sync.

- For installed apps, follow the direct steps using the coordinator’s Tailscale IPv4 address.
- For a direct browser workspace, open **Accounts → Install on another device**, enable private web access and choose **Link browser** for the correct account. Open the private one-time browser link on the intended device. This session is tied to its Tailscale address and can last up to 30 days.
- The optional private installation page uses port 9443 over Tailscale. Anyone allowed to reach it by network policy can download staged builds. Browser restrictions on HTTP may limit clipboard support. The two Linux downloads point to GitHub. For installed apps, direct HTTPS pairing uses port 9044.

## Use Clipboard across devices

1. Open **Clipboard → Manage**. Check sync and automatic capture before copying anything sensitive. New supported desktop pairings turn on sync automatically. Earlier opt-outs stay in place. A linked Mac captures new copies for the linked pool only while that view is open.
2. In the linked portal, select the matching pool, open **Clipboard** and choose **Refresh**. Search by text, filename or device. Use **Copy** for text, **Preview** for supported media, **Copy image** where available or **Download** for a file. The portal never reads your browser clipboard. Attachments transfer on demand.
3. Use an installed app to add or delete items. Windows can share text and delete clips over an encrypted connection to the pool. File uploads from Windows require a direct connection. The portal can read clips from your account’s installed machines while those senders have sync enabled. Turning off sync on the sender removes its items from the portal’s next refresh. Deleting a clip does not erase copies already downloaded or pasted.

**Clipboard → Manage → Keep shared history** sets retention for the account. Choose **1 week**, **1 month**, **3 months** (90 days, the default) or **Unlimited**. A shorter period deletes older items. Unlimited removes the time limit. The coordinator stores up to 32 MiB per file and 256 MiB of attachments per account. A member who can request actions on a machine cannot read its owner’s clips.

### Check an incoming copy

1. Keep the receiving app open and connected. On Mac, check **Clipboard → Manage**. On Windows, check **Auto-text** and **Auto-media**. Enable only what you want to share with your account.
2. Copy a harmless new phrase on the other device, such as “Orchard lunch Thursday”. On Apple devices, check [Universal Clipboard requirements](https://support.apple.com/en-us/102430). On Windows, check [clipboard sync](https://support.microsoft.com/en-us/windows/apps/using-the-clipboard). If an item is only in Windows history, select it with **Windows + V** to make it the active copy.
3. Open **Clipboard** on the receiving computer, then **Clipboard → Refresh** in the same portal pool. Expect one entry attributed to the receiving computer. If it is missing, try pasting into an empty document on that computer to confirm the operating system made it available.

Luma checks future changes while capture is enabled. A newer copy can replace a short-lived item before it arrives. Protected items, unavailable formats and remote file paths are skipped. To share a file, save it locally and use **Add files** on Mac or **Choose file…** on Windows. Windows cloud connections support automatic text sharing. Use a direct connection for Windows media.

## On your phone

Open the [web workspace](https://luma.kaikoh.io/workspace) on your phone and select your linked coordinator.

## Open the receiving app

- **Windows** — Paste the app invitation into the connection screen and choose **Connect to coordinator**. Use a recognizable PC name. Minimize Luma to keep receiving work.
- **A second desktop dashboard** — Choose **Accounts → Join another coordinator**. Name the machine and paste its app invitation. Use **Open linked workspace** to see that account’s requests. Your local dashboard and data stay separate.

If an action times out, check the destination and its activity before sending again. A handoff receipt confirms that the operating system accepted a request. A receiving app may still need input.

| Target | Capabilities and limits |
| --- | --- |
| Mac with native helpers | Installed apps and browsers, notes, timers, maps, clipboard writes, volume and window positioning. Moving windows can require Accessibility permission. Each Apple Shortcut needs review. |
| Windows or Linux coordinator | Luma notes and timers. Windows app launching and window positioning require the separately paired Windows client. |
| Windows native client | Notes, timers, HTTPS links, maps, clipboard writes and window positioning. App launches are limited to Notepad, Calculator, Paint, Explorer, Edge and Settings. |
| Browser | Send commands, inspect receipts, preview documents and media or request an attended desktop session. A browser can view a shared desktop. Install the desktop app to receive device actions or share a screen. |

## Permissions and approvals

On first launch, review the optional permissions for your platform. On Mac, open **Settings → Mac permissions** to review access again. Choose Notifications for timers, Accessibility for window arrangement and approved input, or Screen Recording for supervised screen sharing. If you see **Arrange windows only**, choose **Request input control** to review the additional macOS prompt. The guide shows how many accounts can request control and provides shortcuts to **Accounts**, pairing and Agent settings. Each request to macOS needs your own click. You can skip these and still use chat. Only allow capabilities you intend to use. Pairing does not grant operating system permissions.

Pair only machines and browsers you trust. A supported, explicit command from a paired sender on **your own Luma account** can run immediately. Examples include opening an app, copying text to a clipboard or setting a timer. In regular chat, local dashboard commands on that computer still show an approval step. Interactive Agent can also choose app launches, timers, volume changes and window controls on eligible devices you own. Other accounts always require permission and review. If automatic authorization expires after one minute, check the request on the receiving device.

Eligible routines run after you start or schedule them. Notes, timers, installed app launches, volume, window positioning, maps and HTTPS navigation can qualify. Every target must be your own and support its assigned action. Routines with clipboard writes, reminders, Apple Shortcuts or shared targets require review. Selecting manual review in the portal keeps that choice for future scheduled runs.

| What you want | What to do |
| --- | --- |
| Let another account request specific actions | Choose **Accounts → Share device** and check only the desired actions. Other accounts have no access by default. The receiving device reviews their requests. Revoke the grant to stop new requests. |
| Keep a request on one machine | Name the machine in the request, or use **Saved destinations** for an action on this sender. Conflicting, offline or unavailable saved targets stop the request. |
| Use a less busy machine | Check **Machine pool** for CPU, memory and storage. When an eligible alternative appears, choose the original machine, send to the suggested one or discard the request within two minutes. |
| Approve a suggested note or timer once | Turn on receiving approvals on the destination first. Choose **Approve & run** on the alternative when offered. The destination has one minute to claim it. Choose **Send for review** to keep manual approval. |
| Request desktop control | In **Accounts** on the sharing computer, enable screen requests for the intended account. For a linked desktop, pair its local dashboard and use **Linked pool · Screen control**. Select a computer and request control from chat. The receiving user approves each session unless the Mac owner has explicitly trusted this owner pairing. See [Control](control.md#work-together-on-screen). |

When Luma suggests a less busy machine, its **Approve & run** option for notes and timers starts **off** on the receiving installation. This setting applies to suggested alternatives within your account. Direct commands on your own devices have the separate behavior described above.

| Receiving device | Setting |
| --- | --- |
| Desktop coordinator | **Machine pool → Settings → Accept approved notes and timers** |
| Windows companion | **Account & sharing → Approved notes and timers → Turn on** |

Screen control has a separate permission, off by default even for the owner. Close private windows first. Leave agent steps off unless you intend to permit them. See [screen control and usage](control.md) for session details.

## Ask an AI assistant for help

Copy this prompt or use **Accounts → Install on another device → Copy AI prompt**. Keep credentials, invitation links, dashboard URLs and setup codes private.

```text
Help me install Luma v0.6.37 from the public GitHub release at
https://github.com/kaikoh95/luma/releases/tag/v0.6.37

Choose the installer for my operating system and processor. Use the Apple
silicon DMG, Windows x64 ZIP, or Linux x64 or Arm64 archive.
On a phone, open https://luma.kaikoh.io/workspace in a browser.
Ask before downloading, extracting or replacing files. Verify the file
against the integrity information published with the release.
Stop if verification fails or my operating system warns me.

On Mac, open the DMG, drag Luma to Applications, then eject the disk image.
On Windows keep the complete extracted folder. On Linux run Luma.sh as a
regular user.
Let me review permissions and keep system protections enabled.

Help me choose a computer to run tasks or join one I already use.
On that computer open Settings → Agent settings → Scan this computer.
Check which installed apps, Codex, Gemini, Claude tools and
Ollama, LM Studio or llama.cpp models are available. Tell me what each
provider can access and what it might cost. Let me choose the provider
and connectors. Review any existing skills and their provider routes. Show me Models by feature and help me choose Chat,
Agent and Notes separately on each coordinator. Show me which computer
runs the model and which one performs an action. Leave Apple Intelligence
off unless I choose it. Do not send a test prompt without asking.

Show me how to pair devices on private Wi-Fi or with encrypted Luma sync
at https://luma.kaikoh.io. I will enter the invitation myself.
Never request credentials, private URLs or codes. Leave network settings,
automatic approvals and screen sharing unchanged.
```

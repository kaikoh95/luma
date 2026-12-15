# Install Luma v0.6.24

Choose a Mac, Windows PC or Linux computer as your **coordinator**. It keeps account permissions, routes requests and stores results. Keep it awake with Luma running while you use the other devices. You can start with just that computer.

[Public release](https://github.com/kaikoh95/companion-assistant/releases/tag/v0.6.24) · [Checksum list](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/SHA256SUMS) · [Web workspace](https://luma.kaikoh.io/workspace) · [AI installation prompt](#ask-an-ai-assistant-for-help)

## Choose your package

Download the matching named asset from the release. **Verify it before extracting or opening it.** Public downloads work without signing in or connecting to a VPN.

| Computer or phone | Download | Requirements |
| --- | --- | --- |
| [Mac](../mac/README.md) | [Luma-macOS-arm64.dmg](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-macOS-arm64.zip) | Apple silicon, macOS 14 or later |
| [Windows](../windows/README.md) | [Luma-Windows-x64.zip](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-Windows-x64.zip) | Windows x64 |
| Linux x64 | [Luma-Linux-x64.tar.gz](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-Linux-x64.tar.gz) | Desktop Linux, `uname -m` returns `x86_64` |
| Linux arm64 | [Luma-Linux-arm64.tar.gz](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-Linux-arm64.tar.gz) | Desktop Linux, `uname -m` returns `aarch64` |
| [Android](../android/README.md) | [Luma-Android-debug.apk](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-Android-debug.apk) | Android 8 or later |
| [iPhone](../ios/README.md) | [Unsigned IPA](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-iOS-unsigned.ipa) · [Xcode source ZIP](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-iOS-source.zip) | iOS 17 or later. [Re-signing required for the IPA](#install-the-iphone-app). |

Linux packages need kernel 4.18+, glibc 2.28+ and `xdg-open` for automatic browser launch. Desktop packages include their runtimes. The [local build guide](../README.md#build-and-test) covers building from source.

## Return to your web workspace

After you [link a pool once](#encrypted-luma-sync-across-networks), open the [workspace](https://luma.kaikoh.io/workspace) in any browser and sign in with the same verified account. Select a pool at the top, then choose an authorized machine under **Run on**. You can continue a conversation from **Recent chats** without another invitation. Direct Google sign-in and a Supabase login with the same email are separate identities.

Bookmark [Activity](https://luma.kaikoh.io/workspace#activity), [Usage](https://luma.kaikoh.io/workspace#usage), or [Schedules](https://luma.kaikoh.io/workspace#schedules) to open a specific panel. After sign-in, Luma returns to the selected panel in an accessible pool. These links do not select a machine, send a prompt or grant access. Check the selected pool before you start a task.

Try these steps in the sidebar. On a narrow screen, open the sidebar with the button in the top bar.

1. Check **Machine pool** for online devices and the actions they accept. Pick your own machine in **Companion**. Ask `What model are you using?` or `Show CPU usage`. Use **New chat** to start another conversation. A supported request such as `Note buy tea` can run immediately on your machine. Look for its result in **Activity**.
2. In **Goals → New goal**, choose **One action or a routine**. Enter `Note Start focus block` and `Set a 25 minute timer` on separate lines. Choose **Preview steps**, check each destination and select **Start goal**. Clear **Run these steps without asking again** if you want to approve each action separately. An AI model also enables suggested actions and writing drafts.
3. Open **Schedules → New schedule**. Pick an existing goal, a completed request or **Plan a new task**. Check the steps, time zone, first run and repeat frequency, then choose **Create schedule**. Use **Edit** to change timing or **Pause** to suspend future runs. **Run now** consumes a one-time run. Check an active or blocked goal before starting another.
4. Open **Clipboard** to [read synced items](#use-clipboard-across-devices). **Notes & timers** lets the owner manage notes and timers stored on the coordinator. It leaves local phone and PC notes alone.
5. **Usage** shows model calls, estimated or reported tokens and estimated API costs. Use **Settings → Action destinations** to pin an action to a machine. If that machine becomes unavailable, Luma pauses the request until you fix the connection or change the pin.

If an older browser has a saved pairing, open the workspace there and choose **Link existing pool to my account**. This makes the pool available everywhere you sign in with that account. If the old pairing expired, request a new web invitation.

| What you want | What to do |
| --- | --- |
| End this login | Choose **Sign out**. Other logins, linked pools and chats remain. |
| Delete one conversation | Open it in **Recent chats**, then choose **Settings → Delete current chat**. It disappears across browsers. Machine activity and usage remain. |
| Remove a pool everywhere | Choose **Settings → Remove pool access for this account**. This deletes the selected link’s synced chats and asks the coordinator to cancel pending work, goals and schedules. If it is offline, confirm cancellation with the owner. |

The owner can also revoke the workspace under **Accounts** on the coordinator. Removing a pool leaves installed apps, other pool links and completed work on machines intact.

## Verify the download

For the Mac DMG and [app icons](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-App-Icons.zip), save [Luma-Extras-SHA256SUMS](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/Luma-Extras-SHA256SUMS). For all other packages, save [SHA256SUMS](https://github.com/kaikoh95/companion-assistant/releases/download/v0.6.24/SHA256SUMS) from the same release. In the folder containing the package, run the command for your system. Substitute the exact downloaded filename where needed.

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

For Android, verify the APK with a trusted checksum tool or on a computer before transferring it. Compare the complete digest with the line for that exact filename. Stop if a file or checksum is missing, the results differ or the operating system blocks installation. These development builds include an ad hoc signed Mac app without Apple notarization, an unsigned Windows executable and a development-signed Android APK. Keep system protections enabled.

## Start your coordinator

- **Mac** — Open the DMG, drag Luma to Applications and eject the image. If using the ZIP, unpack it first and move the app to Applications. Open Luma from Applications. Its desktop window appears in the Dock and app switcher. Closing the window keeps the coordinator running. Click the Dock icon to reopen it. Choose **Open web dashboard** there for the owner dashboard. Quitting Luma stops the coordinator.
- **Windows** — Extract the whole ZIP to a folder in your Windows profile. Keep `coordinator` beside `Luma.exe`. Open `Luma.exe` and choose **Start coordinator** on the connection screen or in Settings. A browser opens the owner dashboard. Hosting and native app pairing are separate. To use Windows app launches, window positioning or the Windows clipboard, also pair the Windows app with your chosen coordinator.
- **Linux** — Extract the archive into your home directory. Open its `Luma-Linux-x64` or `Luma-Linux-arm64` folder in a terminal. Run `./Luma.sh` as your usual user. Keep the terminal open while hosting. If the dashboard does not open, use the private link printed by the launcher on this computer. Press **Ctrl+C** in that terminal to stop hosting.

Keep the private owner dashboard URL on this computer. It can authorize local actions. To test the setup, open **Machine pool → Set up pool**, name this machine and save. Select it in the composer, send `Note first test`, and approve the text. Look in **Notes** for the result.

## Discover AI on this computer

Open **Settings → Agent settings** on your coordinator. The setup panel checks this computer when it opens. Expand **On this computer** to see results or select **Scan this computer** to refresh them. This inventory belongs to the coordinator. The web portal and other clients can use the configured Agent through their authorized pairing.

- Review installed desktop apps and command-line tools. A detected Codex or Gemini CLI is informational. A compatible Claude Code installation can supply text generation after you approve it. Desktop app sign-ins remain separate.
- Start the local server for your chosen model, then scan again. Luma checks the standard local model lists for Ollama, LM Studio and llama.cpp. Start or load the intended model in that service if its list is empty. A service running on your computer may forward prompts to a remote provider.
- Choose a model for Agent, review its built-in tools and possible charges, then save. Confirm the provider shown beside the composer before sending a task. See [Agent setup](agent.md) for details. Ordinary chat has a separate model selection.

## Choose a local model

Luma checks for Apple Intelligence when a supported Mac coordinator starts. If it is available, it is the default for AI chat, writing and plan suggestions. Other coordinators start with **Built-in commands**. You can pair devices, run supported commands and check live readings without a model.

To use an existing local Ollama installation on a Mac, Windows or Linux coordinator, start Ollama there with a model already installed. Open the coordinator’s **Settings → AI provider → On this computer**, choose **Check Ollama**, select a model, enable AI and choose **Save settings**. The choice applies to every client using that coordinator. Luma checks the local service at `127.0.0.1` on port `11434`. It does not download models. If the service or selected model is unavailable, choose the default in Settings.

Ask `What model are you using?` in **Companion** to verify the selection. Try `Give me three ideas for a picnic lunch` to test conversational replies. Verify generated facts and read each proposed action before starting an AI plan. Local models have no per-call API charge. **Usage** uses reported token counts when available and marks estimates.

To connect **GPT, Claude, Gemini, Grok or another Ollama endpoint**, open **Settings → AI provider** on the coordinator. Read [AI and background chats](ai.md) for exact setup, costs, privacy and examples. The web workspace follows that selection. It never needs an API key in chat.

In either Chat or Agent, the coordinator owner can select the Mac or Linux coordinator and ask `Check my tmux sessions`. The request goes directly to the coordinator without a model call or second approval. The answer lists up to 48 names with window counts and attached status. Luma reads the default server for the user running Luma. It looks for tmux in `/opt/homebrew/bin`, `/usr/local/bin` and `/usr/bin`. Pane contents, terminal input and scheduled session checks are unavailable.

## Connect another device

Choose one connection method for each installation. **A new portal account starts with no machine access.** Use a separate coordinator account for each person. Pair each installed app separately. A hosted web workspace needs one invitation per pool link. Only link to a coordinator whose administrator you trust.

### Direct Wi-Fi

1. Put the coordinator and the receiving device on the same trusted private network. On the coordinator choose **Accounts → Pair device** for the intended account.
2. Select a reachable private IPv4 address under **Direct connection** and choose **Create pairing code**. Issue one invitation at a time.
3. Within five minutes, scan the code or paste the invitation directly into the receiving app. Keep the entire link private. The installed client verifies the coordinator’s certificate against the invitation.
4. Confirm the account and machine names at both ends. Open the receiving app and send `Set a 5 minute timer` from another device. Check the selected machine and receipt. Approve the request there if it came from another account.

Direct pairing supports shared clipboard history and files. Turn on **Clipboard** sync on each participating device in the same account. Start with a short text clip, then try a photo. A device grant to someone else leaves this history private.

### Encrypted Luma sync across networks

Luma sync works without Tailscale. The coordinator and participating clients need internet access. The coordinator reads tasks and controls access. Use v0.6.24 on the coordinator and receiving devices for the current workspace and automatic execution features.

1. **Register the coordinator.** If the owner has already connected it, skip this step. The owner signs in at [luma.kaikoh.io](https://luma.kaikoh.io), opens the [web workspace](https://luma.kaikoh.io/workspace) and chooses **Connect coordinator**. In the local dashboard, open **Machine pool → Luma sync** or **Accounts → Set up Luma sync**, paste the setup code within five minutes and choose **Connect**. Registration alone leaves the workspace unlinked.
2. **Invite the intended account.** On the coordinator, open **Machine pool → Pair machine** and select the person’s local account. Choose **Pair app** for an installed client or **Pair web workspace** to link their portal account. Keep the one-time link private and use it within five minutes.
3. **Link the pool.** For an app invitation, paste it into the receiving app. For a web invitation, sign in as the intended user, paste it under **Link a machine pool to your account** and choose **Link pool**. To add another pool, use **Settings → Link another pool** with its own invitation.
4. **Verify access.** Check the pool, account, machine and allowed requests. Other accounts’ machines stay private until the owner shares specific actions. A browser sends requests and reads results. Only installed machines receive actions.

Pool links expire with coordinator registration, which lasts up to 30 days. Check **Manage Luma sync** on the coordinator. Until expiry or revocation, [sign in on another browser](#return-to-your-web-workspace) to use your linked pools. **Disconnect sync** on the coordinator removes its sync clients and their pending work, goals and schedules. Direct pairings stay connected.

The portal stores encrypted pool access and recent web conversations, up to 128 KiB of encoded chat history per linked pool across all its threads. Older messages drop off first. The portal can derive your account key when you sign in, so use a portal and identity provider you trust. Installed app chats stay separate. The portal fetches eligible synced clips from the coordinator when you open Clipboard.

Native apps paired with Luma sync can send tasks, including explicit `Copy welcome home` actions. Direct connections are required to contribute to clipboard history. The hosted workspace can [read eligible clips](#use-clipboard-across-devices). A paired encrypted web workspace can request a supervised session on an eligible Mac coordinator. See [permissions and approvals](#permissions-and-approvals). Hosting your own portal deployment is covered in [self-hosting](self-hosting.md).

### Optional Tailscale

Use [Tailscale](tailscale.md) when you want a direct private connection across networks, such as file sync away from home. It is optional for local Wi-Fi, public downloads and encrypted Luma sync.

- For installed apps, follow the direct steps using the coordinator’s Tailscale IPv4 address.
- For a direct browser workspace, open **Accounts → Install on another device**, enable private web access and choose **Link browser** for the correct account. Open the private one-time browser link on the intended device. This session is tied to its Tailscale address and can last up to 30 days.
- The optional private installation page uses port 9443 over Tailscale. Anyone allowed to reach it by network policy can download staged builds. Browser restrictions on HTTP may limit clipboard support. The two Linux downloads point to GitHub. For installed apps, direct HTTPS pairing uses port 9044.

## Use Clipboard across devices

1. On an installed device connected directly over Wi-Fi or Tailscale, turn on **Clipboard** sync. Share a harmless test phrase or picture. For direct two-way sharing, enable sync separately on another device paired to the same account.
2. In the linked portal, select the matching pool, open **Clipboard** and choose **Refresh**. Search by text, filename or device. Use **Copy** for text, **Preview** for supported media, **Copy image** where available or **Download** for a file. The portal never reads your browser clipboard. Attachments transfer on demand.
3. To add or delete items, use a direct client. The portal can read clips from your account’s installed machines while those senders have sync enabled. Turning off sync on the sender removes its items from the portal’s next refresh. Deleting a clip does not erase copies already downloaded or pasted.

Clips expire after 24 hours. The coordinator keeps up to 50 items per account, up to 32 MiB per attachment and 256 MiB of attachments in total per account. Granting a different account permission to request actions on a machine leaves this history private. Automatic capture on a desktop can include sensitive material. Check the capture switches before copying private text or files.

## Install the iPhone app

Choose one package and [verify its checksum](#verify-the-download) before opening or signing it. Signing changes the file’s digest. The iPhone app and widget in Luma v0.6.24 use version 1.0.9, build 10.

**Unsigned IPA** — The prebuilt arm64 package requires re-signing before installation. Use your Apple team to provision and sign both the app and the embedded widget for your iPhone. The widget identifier must equal the app identifier followed by `.quick`. Keep your signing credentials, provisioning profiles and signed copy private. See Apple’s [development device guide](https://developer.apple.com/documentation/xcode/distributing-apps-to-your-development-devices).

**Xcode source ZIP** — For a guided build on a Mac, unzip the source and open `ios/Luma.xcodeproj` in Xcode 26.1 or later. Choose your signing team for both targets. If prompted, choose a unique app identifier and append `.quick` for the widget. Select your iPhone and run the **Luma** scheme. The private installer serves this source ZIP directly when available. Its IPA link goes to GitHub.

## Open the receiving app

- **Windows** — Paste the app invitation into the connection screen and choose **Connect to coordinator**. Use a recognizable PC name. Minimize Luma to keep receiving work.
- **A second desktop dashboard** — Choose **Accounts → Join another coordinator**. Name the machine and paste its app invitation. Use **Open linked workspace** to see that account’s requests. Your local dashboard and data stay separate.
- **Android** — Open the verified APK in Downloads, review the installer and confirm installation yourself. Open Luma and paste or scan the app invitation.
- **iPhone** — Open the signed app and scan or paste the invitation. Check the coordinator address, then tap **Pair iPhone**. See the [iPhone guide](../ios/README.md) for widgets and Shortcuts.

Keep phone apps in the foreground for new requests. If an action times out, check the destination and its activity before sending again. A handoff receipt confirms that the operating system accepted a request. A receiving app may still need input.

| Target | Capabilities and limits |
| --- | --- |
| Mac with native helpers | Installed apps and browsers, notes, timers, maps, clipboard writes, volume and window positioning. Moving windows can require Accessibility permission. Each Apple Shortcut needs review. |
| Windows or Linux coordinator | Luma notes and timers. Windows app launching and window positioning require the separately paired Windows client. |
| Windows native client | Notes, timers, HTTPS links, maps, clipboard writes and window positioning. App launches are limited to Notepad, Calculator, Paint, Explorer, Edge and Settings. |
| iPhone | Notes, timer notifications, HTTPS links, Apple Maps, text copy and undated Reminders. Allow the relevant iOS permissions. |
| Android | Notes and clipboard writes, plus Clock, maps and browser handoffs when supported by installed apps. The receiving app may ask for confirmation. |
| Browser | Send commands and inspect receipts. An approved Mac session can also provide supervised screen control. Install a native client to receive device actions. |

## Permissions and approvals

On first launch, review the optional permissions for your platform. On Mac, open **Settings → Mac permissions** to review access again. Choose Notifications for timers, Accessibility for window arrangement and approved input, or Screen Recording for supervised screen sharing. If you see **Arrange windows only**, choose **Request input control** to review the additional macOS prompt. The guide shows how many accounts can request control and provides shortcuts to **Accounts**, pairing and Agent settings. Each request to macOS needs your own click. You can skip these and still use chat. Only allow capabilities you intend to use. Pairing does not grant operating system permissions.

Pair only machines and browsers you trust. A supported, explicit command from a paired sender on **your own Luma account** can run immediately. Examples include opening an app, copying text to a clipboard or creating an iPhone reminder. In regular chat, local dashboard commands on that computer still show an approval step. Interactive Agent can also choose app launches, timers, volume changes and window controls on eligible devices you own. Other accounts always require permission and review. If automatic authorization expires after one minute, check the request on the receiving device.

Eligible routines run after you start or schedule them. Notes, timers, installed app launches, volume, window positioning, maps and HTTPS navigation can qualify. Every target must be your own and support its assigned action. Routines with clipboard writes, reminders, Apple Shortcuts or shared targets require review. Selecting manual review in the portal keeps that choice for future scheduled runs.

| What you want | What to do |
| --- | --- |
| Let another account request specific actions | Choose **Accounts → Share device** and check only the desired actions. Other accounts have no access by default. The receiving device reviews their requests. Revoke the grant to stop new requests. |
| Keep a request on one machine | Name the machine in the request, or use **Saved destinations** for an action on this sender. Conflicting, offline or unavailable saved targets stop the request. |
| Use a less busy machine | Check **Machine pool** for CPU, memory and storage. When an eligible alternative appears, choose the original machine, send to the suggested one or discard the request within two minutes. |
| Approve a suggested note or timer once | Turn on receiving approvals on the destination first. Choose **Approve & run** on the alternative when offered. The destination has one minute to claim it. Choose **Send for review** to keep manual approval. |
| Request supervised Mac screen control | On a supported Mac coordinator, open **Accounts**, select the requesting account and allow screen control requests. From its direct or encrypted web workspace, request a session. The Mac user approves each session in the native app for up to five minutes. Either side can stop. |

When Luma suggests a less busy machine, its **Approve & run** option for notes and timers starts **off** on the receiving installation. This setting applies to suggested alternatives within your account. Direct commands on your own devices have the separate behavior described above.

| Receiving device | Setting |
| --- | --- |
| Desktop coordinator | **Machine pool → Settings → Accept approved notes and timers** |
| Windows companion | **Account & sharing → Approved notes and timers → Turn on** |
| iPhone | **Devices → Remote approval → Run approved notes and timers** |
| Android | **••• → Remote approval → Turn on** |

Screen control has a separate permission, off by default even for the owner. Close private windows first. Leave agent steps off unless you intend to permit them. See [screen control and usage](control.md) for session details.

## Ask an AI assistant for help

Copy this prompt or use **Accounts → Install on another device → Copy AI prompt**. Keep credentials, invitation links, dashboard URLs and setup codes private.

```text
Help me install Luma v0.6.24 from the public GitHub release at
https://github.com/kaikoh95/companion-assistant/releases/tag/v0.6.24

Identify my operating system and CPU architecture. Confirm the matching
macOS arm64 ZIP, Windows x64 ZIP, Linux x64 or arm64 tar.gz, Android APK
or iPhone package. For iPhone ask me to choose the unsigned IPA or Xcode
source ZIP. I will provision and re-sign both the app and widget myself.
Ask before downloading, extracting or replacing files.
Compare the package SHA-256 with its entry in that release’s SHA256SUMS.
Stop on a mismatch, missing checksum or operating system warning.
Keep system protections enabled. I will handle signing and permissions.

On Mac, move Luma.app to Applications and verify its desktop window and
Dock icon. On Windows keep the complete extracted folder. For Linux use
the included Luma.sh as a regular user. Review the first-run permissions
with me and let me decide each OS prompt. Leave protections enabled.

On my coordinator open Settings → Agent settings → Scan this computer.
Expand On this computer and report installed apps, Codex, Gemini and
Claude tools, and Ollama, LM Studio or llama.cpp models. Separate
detected tools from usable providers. Show which models may send data
off this machine or incur charges. Show me the built-in tools and explain that Agent can keep working and using tokens until it finishes or stops. Let me choose the provider and optional connector tools.
Do not inspect secrets, start servers or send a test prompt on my behalf.

Help me choose a coordinator or join an existing one. Show me the local
Wi-Fi option, encrypted Luma sync at https://luma.kaikoh.io and optional
Tailscale for a direct connection across networks. Guide me to create an
invitation for the correct account and client type. I’ll enter it myself.
Never request credentials, private URLs or codes. Leave network settings,
device actions, automatic approvals and screen sharing unchanged.
```

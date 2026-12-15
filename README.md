# Luma

Luma is an animated companion for computers, phones and browsers. Ask it to open a site, save a note or run a routine across your devices. Choose a **Mac, Windows PC or Linux computer** to coordinate your machines. That computer manages your accounts, permissions, requests and results.

[Download v0.4.0](https://github.com/kaikoh95/companion-assistant/releases/tag/v0.4.0) · [Installation guide and AI prompt](docs/install.md) · [Luma portal](https://luma.kaikoh.io) · [Watch the walkthrough](docs/Luma-preview.mp4) · [Build checks and known gaps](docs/verification.md)

![Luma running on a Mac](docs/screens/welcome.png)

## Start here

1. Choose an always-available computer from the first three rows below. Download its package and [verify the SHA-256 checksum](docs/install.md#verify-the-download) before opening it.
2. Start the coordinator. In its dashboard, open **Machine pool → Set up pool** and give the computer a name such as `Studio`. Keep it running and awake while other devices need it.
3. Send `Set a 5 minute timer` to that computer. Review the duration and choose **Approve & run**. You can try this before adding another device.
4. Install Luma on another device. On trusted Wi-Fi, open **Accounts → Pair device** on the coordinator, select your account and the reachable address, then choose **Create pairing code**. Scan or paste the one-use invitation in the receiving app within five minutes.
5. Select your new device under the message box. Send `Note bring the tickets`. Approve the text on the receiving device and look for its receipt on the sender. Keep mobile clients open while they receive work.

| Platform | v0.4.0 package | First launch |
| --- | --- | --- |
| Apple silicon Mac | [Mac installer](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-macOS-arm64.zip) | Open the DMG, drag Luma to Applications, eject the disk and open Luma. The [menu bar](mac/README.md) keeps the coordinator running when you close its window. |
| Windows x64 | [Windows ZIP](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Windows-x64.zip) | Extract the entire ZIP. Open `Luma.exe` and choose **Start coordinator**. To receive [native Windows actions](windows/README.md), pair the app with the chosen coordinator. |
| Linux desktop | [x64 archive](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Linux-x64.tar.gz) · [arm64 archive](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Linux-arm64.tar.gz) | Extract the archive. In its folder run `./Luma.sh` as your regular user. Keep the terminal open. |
| Android 8+ | [Development APK](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Android-debug.apk) | Review the installer, open Luma and pair your phone. See [widgets and sharing](android/README.md). |
| iOS 17+ | [Xcode project](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-iOS-source.zip) | On a Mac with Xcode 26.1+, sign the app and widget and run the Luma scheme on your iPhone. See [iPhone setup](ios/README.md). |
| Browser | [Encrypted web workspace](https://luma.kaikoh.io/workspace) | Link a pool once. Sign in to the same account in any browser to use your authorized machines and continue recent web chats. |

These are development packages. The Mac app has an ad hoc signature without Apple notarization, Windows is unsigned, and Android uses a development key. Use [additional checksums](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Extras-SHA256SUMS) for the Mac disk image and the [icon pack](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-App-Icons.zip). Check the other packages in [SHA256SUMS](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/SHA256SUMS). If the operating system blocks a build, stop and verify it with the publisher.

On a Mac, enable [launch at login and automatic recovery](docs/mac-login.md) to keep a coordinator available after you log back in. The [portal monitor](docs/portal-monitor.md) runs separately on the portal host.

## Choose a connection

**New portal accounts start with no device access.** Public GitHub downloads require neither an account nor a VPN. Local pairing works without a website login. The coordinator owner chooses what each person can use.

| Connection | When to use it | How to connect |
| --- | --- | --- |
| Direct private Wi-Fi | Installed apps on a trusted network, including full clipboard history and file transfer | Choose the coordinator’s reachable Wi-Fi address under **Accounts → Pair device**. |
| Luma sync | Encrypted tasks, machine availability and web chats across networks | On the [portal](https://luma.kaikoh.io/workspace), choose **Connect coordinator**. Enter the setup code under **Accounts → Set up Luma sync** on the coordinator. Use **Pair app** for each installation or **Pair web workspace** once per pool link. |
| Optional Tailscale | Direct connections across networks, including shared clips, files and private browser profiles | Use the coordinator’s Tailscale address for an installed app. For a private browser, enable private web access and use **Link browser**. Follow the [Tailscale guide](docs/tailscale.md). |

Luma sync and direct Wi-Fi work without Tailscale. Direct and encrypted web workspaces can request a supervised session on an eligible Mac coordinator. Shared clipboard history and file transfer require a direct connection. A typed `Copy hello` command is an explicit request to write text on the chosen machine.

**Use your pools in another browser.** Paste the web invitation in the workspace and choose **Link pool**. For a previously saved pairing, choose **Link existing pool to my account** in the original browser. To connect more pools, choose **Settings → Link another pool**. Whenever you sign in with the same verified identity, select a pool and an authorized machine. Links expire with the coordinator’s registration, within 30 days. [Setup and access controls](docs/install.md#return-to-your-web-workspace)

To connect another desktop dashboard, use **Accounts → Join another coordinator** and paste an app invitation. **Open linked workspace** shows that account’s requests separately. A linked computer reports its supported actions and may supply app and browser names for routing. A linked browser can send requests and review results. Only installed machines receive device actions.

[Connection walkthrough](docs/install.md#connect-another-device) · [Self-hosting](docs/self-hosting.md) · [Install page](docs/screens/installer.png) · [Browser on a phone](docs/screens/browser-phone.png)

## Permissions and machine choices

- **Accounts** lets you add a separate account for each person. Other accounts start with no access. Choose **Share device** and grant specific actions. Requests from another account still need approval on the receiving machine. Revoking access leaves the owner’s devices paired. See [sharing](docs/sharing.md).
- **Machine pool** shows CPU, memory and storage readings where available. Other accounts with a grant see availability. Detailed readings stay in the owning account. Set a reserve for each resource. These thresholds guide suggestions and do not limit the operating system’s resource use.
- When a machine is near capacity, Luma can offer another permitted machine with room to spare. Review the request and choose where to send it, keep the original machine or discard it. The choice expires after two minutes. Named targets and saved destinations stay fixed.
- **Approve & run** on an eligible alternative approves that one request. To receive pre-approved notes and timers from your own account, explicitly enable remote approval on the destination. It starts off. The receiving app has one minute to claim the approval. Other actions and requests from other accounts still need review. [See the controls for each platform](docs/install.md#permissions-and-approvals).

## Workflows

- For **web navigation** on a Mac, try **Open Safari and go to Reddit**. Review the browser and exact URL, then choose **Approve & run**. Luma discovers installed Mac applications and HTTPS handlers. Apple Intelligence resolves known sites. For a precise URL or when AI is off, try **Open Safari and go to https://www.reddit.com/**. A receipt confirms the browser accepted the link. It cannot prove the page finished loading.
- For **routines and schedules** on a Mac coordinator, try **Every weekday at 9 am, open Safari and go to Reddit then wait 10 minutes then open Calendar**. Choose **Review schedule**, inspect all steps and time, optionally authorize eligible Mac actions and choose **Create schedule**. A preview never starts a schedule. A plan is also saved in Goals. Use **Schedules** to edit, pause, resume, run immediately or remove a schedule. A completed action in chat can be scheduled again.
- Under **Appearance**, choose light, dark or system in Settings. Toggle the animated character independently.

[Accounts preview](docs/screens/accounts.png) · [Schedule preview](docs/screens/schedules.png) · [Dark appearance](docs/screens/evening.png)

## Clipboard history

![Clipboard with an image, a shared text clip, an audio recording and a document](docs/screens/clipboard.png)

1. On each directly connected device in your account, open **Clipboard** and turn on sync. On the Mac press **⌥ ⇧ V** when available or choose **Clipboard History** in the menu bar.
2. Use **Add files**, drop files into Clipboard, or paste an image. Choose **Share text** for text. Mac **Paste file** imports the current picture or files from Finder. Under **Manage**, new text capture and automatic image and file capture have separate switches. Both are optional.
3. Search by contents of text clips, filename or format. With the search field focused, use the arrow keys to select, Return to copy or preview, and Shift Return to preview a file. Copy images as pixels, choose **Copy as file** on Mac to paste a file into Finder, or save with the download button. Browser support varies. Use **Save** for files a browser cannot put on the clipboard.
4. Clips expire after 24 hours. An account can keep 50 clips and 256 MiB of attachments, up to 32 MiB per file. The coordinator stores the original bytes. Supported images have thumbnails. Audio and video playback depends on device codecs. Deleting a clip removes it from synced history. Any copies saved or pasted elsewhere remain.

## What to try

- **⌥ Space** toggles the Mac window when the shortcut is available. **⌘ K** starts a conversation. **⌘ /** opens Quick actions. Type part of an app name, navigate with the arrow keys, then press Return. **⌘ ,** opens Settings.
- **Open Safari on my Mac**, **Set volume to 30%**, **Tile window left**, **On my iPhone, remind me to call Lee**, **Send https://example.org to my phone**. If several devices match, use the destination picker. Window positioning requires Accessibility permission. A named Apple Shortcut can run multiple actions, so inspect it before approving.
- **Dashboard** shows paired devices, active requests, recent receipts and open goals for this machine. The menu bar badge counts pending Mac requests. Phone clients check for work in the foreground. Reopen the client after returning from another app.
- Under **Goals → New goal → Run actions in sequence**, enter one action per line. Try `Note Start focus block` followed by `Set a 25 minute timer`. Check the plan and press **Approve plan**. On the owner dashboard you can choose a different compatible destination for individual steps before starting. The app waits for each receipt before advancing. Starting a timer completes its action immediately.
- **Plan actions with AI** on supported Mac coordinators proposes editable commands. Try *Prepare for 20 minutes of focus. Open Notes, turn the volume down to 20% and start a timer.* Review the list for missing or incorrect actions before starting. Built-in commands work even when the model is off.
- **Write, review and revise with AI** turns a brief into a draft, critique and revision. Try *Write a warm invitation under 45 words for a Saturday picnic at 11. Ask everyone to bring water.* On Mac, **Request changes** updates the note. A writing goal started elsewhere keeps the result in that device’s goal on the coordinator. Check facts and quality before accepting.
- To **turn a clip into a brief**, select the sparkle icon on a text clip or note and edit the brief before sending it to the Mac’s on-device model.

## Control, routing and usage

- Use **Saved destinations** in Accounts or browser Settings to route one action type from this client to a named machine. Try “On Studio Mac, open Safari” for a one-off request. Only an account’s own devices and specifically granted actions are eligible.
- **Screen control** starts off for every account. On a supported Mac coordinator, open **Accounts**, select the requesting account and allow screen control requests. Request a session from a paired workspace. Someone at the Mac approves each session for up to five minutes. Either side can stop sharing. Agent steps require separate approval.
- **Usage** shows estimated model tokens, API cost, account totals and up to 250 recent sessions. A built-in command can use zero model calls. These figures track Luma conversations. They exclude hosting costs and the separate development log.
- [Control guide](docs/control.md) covers permissions, session expiry, chat-driven agent steps, direct links and limits.

## How Luma works

The coordinator stores goals and action receipts across restarts. An approved plan created on the coordinator starts its local timers and saves its local notes automatically. A supported Mac can also run explicitly approved local app launches, window layout, volume, maps and HTTPS navigation in a plan. Apple Shortcuts, clipboard writes and remote device actions require their own confirmations. Unanswered requests expire after 24 hours. If an action starts and no receipt arrives for five minutes, Luma reports an uncertain result. Check the device before retrying. Stopping a plan withdraws pending work and leaves completed actions intact. A handoff means an app received the request. The app may still require your input.

**Wait** pauses a routine for up to 24 hours, including across restarts. Set a timer to get a notification and continue immediately. A repeating schedule can run every 5 to 10,080 minutes, daily, on weekdays or weekly. Local times use the saved time zone. Missed runs after sleep coalesce into one catch-up. Active or blocked work prevents overlap. Pausing or removing a schedule stops future launches. To stop an active run, use Goals. Each schedule keeps the last 12 runs.

Writing runs use [Apple’s on-device Foundation Models](https://developer.apple.com/documentation/foundationmodels/generating-content-and-performing-tasks-with-foundation-models) when available on the Mac. You can disable AI in Settings. The built-in parser handles common commands first. The optional model can also answer chat messages and propose supported actions. Generated proposals go through validation and the same confirmation flow. Explicit English word limits such as “under 50 words” trigger up to three revision attempts. If a step cannot finish, Luma pauses for review. It cannot independently browse arbitrary websites, operate every interface, or verify every claim.

## Privacy and limits

- The owner dashboard runs on the coordinator at loopback port 9043. Its private launch URL grants owner access. Keep it on that computer. Use the paired workspace for another browser.
- Direct apps connect over HTTPS on TCP port 9044 and verify the certificate fingerprint in the invitation. If an address changes, reconnect or issue a fresh invitation. Optional Tailscale browser access uses port 9443. Anyone your network allows to reach that port can fetch staged downloads. Account access requires an invitation.
- Luma sync encrypts messages between paired clients and the coordinator. The portal can see routing identifiers, network addresses, timing and message sizes. The coordinator can read your work. Keep its host account, private setup codes and device invitations secure. Check activity after a timeout before sending an action again.
- The portal stores encrypted access details and up to 128 KiB of encoded recent web chats per pool link. Its server can derive your account key when you sign in. Trust the portal and identity provider with that access. Installed app chats and clipboard history stay separate.
- **Sign out** ends only the current login. **Settings → Remove pool access for this account** revokes the selected link in every browser and deletes its synced chats. The coordinator owner can also revoke the workspace from **Accounts**.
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
node tests/portal-account-ui.js
./mac/build.sh --bundle
./mac/test.sh --web
node tests/navigation-smoke.js
node tests/model-smoke.js
LUMA_TAILSCALE_SMOKE=1 node tests/tailscale-smoke.js
./ios/check.sh
./ios/check.sh iphoneos
(cd android && ./build.sh && node test/transport.mjs)
(cd windows && ./build-mac.sh --test)
```

The browser suite uses a local Chrome installation or Playwright Chromium. If necessary run `npx playwright install chromium` first. The packaged Mac app uses the first standalone Node.js binary on PATH or a path selected with `LUMA_NODE`. Use the individual platform guides for build prerequisites.

[Design exploration](docs/brainstorm.md) · [Device protocol](docs/protocol.md) · [Verification](docs/verification.md)

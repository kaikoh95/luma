# Luma

An animated personal companion for your Mac, iPhone, Android phone, Windows PC and browser. Give it a task, check where it will run, and follow the result. Your Mac hosts the local hub and optional language model.

![Luma on the Mac](docs/screens/welcome.png)

[Download Luma](https://github.com/kaikoh95/companion-assistant/releases/latest) · [Installation guide and AI prompt](docs/install.md) · [Pair and share devices](docs/sharing.md) · [Request control, routes and metrics](docs/control.md) · [Watch the walkthrough](docs/Luma-preview.mp4) · [Build checks and known gaps](docs/verification.md)

## Start here

1. Download the [Apple silicon build](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-macOS-arm64.zip) and [check the SHA-256](docs/install.md). Unzip the archive, move Luma to Applications and open it. The bundled build includes its runtime. Keep Luma open while other devices need the hub. Closing the window leaves it in the menu bar. Quitting stops the hub.
2. Ask **Set a 5 minute timer**. Confirm the duration and choose **Approve & run**. Allow notifications if you want an alert while the window is hidden.
3. Select **Accounts → Pair device** on your account and choose the Mac’s private Wi-Fi address. Use a network the other device can reach. Scan the one-use code or paste the link into the Luma client within five minutes. Keep the Mac awake.
4. Select another device under the message box. Try **Note bring the tickets**. Check the full text before approving on the receiving device. The receipt appears on the sender.

| Platform | Launch or install | Details |
|---|---|---|
| Mac | [Apple silicon ZIP](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-macOS-arm64.zip) | [Menu bar, controls, keyboard shortcut and permissions](mac/README.md) |
| Web | Select **Open web dashboard** from the Mac menu bar | Chat, goals, schedules, approvals, accounts, notes, text, files and media. The dashboard stays on this Mac. |
| iPhone | [Source archive](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-iOS-source.zip) · Open [Luma.xcodeproj](ios/Luma.xcodeproj) in Xcode and select a signing team for the app and widget | [iOS 17+, widgets and Shortcuts](ios/README.md) |
| Android | [Development APK](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-Android-debug.apk) | [Android 8+, widget and Share menu](android/README.md) |
| Windows | Extract [Windows x64](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-Windows-x64.zip) and open Luma.exe | [Pairing, controls and clipboard](windows/README.md) |

These are development builds. iOS needs device signing. Windows and the Android APK are intended for direct testing. The Mac build is ad hoc signed and has no notarization. Compare your file against [SHA256SUMS](https://github.com/kaikoh95/companion-assistant/releases/latest/download/SHA256SUMS). Keep your operating system protections enabled.

## Install from another machine

The [GitHub release](https://github.com/kaikoh95/companion-assistant/releases/latest) is public. Anyone can download the packages without a VPN or GitHub account. The release contains no hub address, invitation, private data or account access.

In **Accounts → Install on another device**, choose **Copy GitHub link**, **Show QR** or **Copy AI prompt**. For platform-specific instructions, open **Install steps**. For a new setup, start Luma on the Mac and use its menu bar item to open the local dashboard.

- **Pair an installed machine** using **Accounts → Pair device** on the primary Mac. Select the account, choose the private Wi-Fi address, then create a fresh code. On a second Mac open **Accounts → Join another Mac** and paste the private app invite. Its linked workspace receives approvals and has a separate shared clipboard. **Back to this Mac** opens the local hub again. The second Mac supplies app and browser names at pairing. Re-pair after significant app changes.
### Optional Tailscale access

A private [Tailscale setup](docs/tailscale.md) is available for remote browser sessions and devices outside the local network. Skip this section for GitHub downloads and local app pairing.

- **Link a browser** using **Accounts → Link browser** when private access is enabled. Open the single-use link in the desired browser profile, name it and sign in. The session lasts up to 30 days, survives reloads and is tied to the originating Tailscale IP. The browser can send requests to installed machines, manage its goals and schedules, and share clips. It cannot receive machine actions. A separate screen permission lets it request a short, supervised session on the Mac. Browser and machine invites are separate. Accounts includes a separate disconnect control for each installation and browser session.
- **Keep it private**. The remote address is `http://<Mac Tailscale IPv4>:9443/install`. The Mac verifies the numeric interface and accepts direct Tailscale addresses. Tailscale encrypts the connection between nodes. Browsers see HTTP and may limit downloads, clipboard access and other features. Use an installed app for native controls. This setup requires no public DNS, certificate issuance, exit node, Serve or Funnel. Anyone allowed to reach this port by your tailnet policy can download builds. Account data requires a separate invitation. **Turn off web access** stops the download page and remote browsers without unpairing native devices.
- **Stage downloads on a replacement hub** with `./scripts/stage-installers.sh` from the project checkout. It verifies the hashes and copies the four build artifacts to `~/Library/Application Support/Luma/Installers`. The Mac app archive itself contains no account data or other installers.

[Install page](docs/screens/installer.png) · [Browser on a phone](docs/screens/browser-phone.png) · [Linked browser](docs/screens/browser.png)

## Workflows

- **Accounts**. Each person gets a local account on this Mac. For a second person, choose **Add account**, pair their devices to that account and select **Share device** to grant specific actions. Keep your personal pairing code private. The [sharing guide](docs/sharing.md) explains Tailscale and the difference between connecting and granting permission.
- **Web navigation**. Try **Open Safari and go to Reddit**. Review the browser and exact URL, then choose **Approve & run**. Luma discovers installed Mac applications and HTTPS handlers. Apple Intelligence resolves known sites. For a precise URL or when AI is off, try **Open Safari and go to https://www.reddit.com/**. A receipt confirms the browser accepted the link. It cannot prove the page finished loading.
- **Routines and schedules**. On Mac or web, try **Every weekday at 9 am, open Safari and go to Reddit then wait 10 minutes then open Calendar**. Choose **Review schedule**, inspect all steps and time, optionally authorize eligible Mac actions and choose **Create schedule**. A preview never starts a schedule. A plan is also saved in Goals. Use **Schedules** to edit, pause, resume, run immediately or remove a schedule. A completed action in chat can be scheduled again.
- **Appearance**. Choose light, dark or system in Settings. Toggle the animated character independently.

[Accounts preview](docs/screens/accounts.png) · [Schedule preview](docs/screens/schedules.png) · [Dark appearance](docs/screens/evening.png)

## Clipboard history

![Clipboard with an image, a shared text clip, an audio recording and a document](docs/screens/clipboard.png)

1. On each of your devices open **Clipboard** and turn on sync. On the Mac press **⌥ ⇧ V** when available or choose **Clipboard History** in the menu bar.
2. Use **Add files**, drop files into Clipboard, or paste an image. Choose **Share text** for text. Mac **Paste file** imports the current picture or files from Finder. Under **Manage**, new text capture and automatic image and file capture have separate switches. Both are optional.
3. Search by contents of text clips, filename or format. With the search field focused, use the arrow keys to select, Return to copy or preview, and Shift Return to preview a file. Copy images as pixels, choose **Copy as file** on Mac to paste a file into Finder, or save with the download button. Browser support varies. Use **Save** for files a browser cannot put on the clipboard.
4. Clips expire after 24 hours. An account can keep 50 clips and 256 MiB of attachments, up to 32 MiB per file. The hub stores the original bytes. Supported images have thumbnails. Audio and video playback depends on device codecs. Deleting a clip removes it from synced history. Any copies saved or pasted elsewhere remain.

## What to try

- **⌥ Space** toggles the Mac window when the shortcut is available. **⌘ K** starts a conversation. **⌘ /** opens Quick actions. Type part of an app name, navigate with the arrow keys, then press Return. **⌘ ,** opens Settings.
- **Open Safari on my Mac**, **Set volume to 30%**, **Tile window left**, **On my iPhone, remind me to call Lee**, **Send https://example.org to my phone**. If several devices match, use the destination picker. Window positioning requires Accessibility permission. A named Apple Shortcut can run multiple actions, so inspect it before approving.
- **Dashboard** shows paired devices, active requests, recent receipts and open goals for this Mac. The menu bar badge counts pending Mac requests. Phone clients check for work in the foreground. Reopen the client after returning from another app.
- **Goals → New goal → Run actions in sequence**. Enter one action per line. Try `Note Start focus block` followed by `Set a 25 minute timer`. Check the plan and press **Approve plan**. On Mac and web you can choose a different compatible destination for individual steps before starting. The app waits for each receipt before advancing. Starting a timer completes its action immediately.
- **Plan actions with AI** on Mac and web proposes editable commands. Try *Prepare for 20 minutes of focus. Open Notes, turn the volume down to 20% and start a timer.* Review the list for missing or incorrect actions before starting. Built-in commands work even when the model is off.
- **Write, review and revise with AI** turns a brief into a draft, critique and revision. Try *Write a warm invitation under 45 words for a Saturday picnic at 11. Ask everyone to bring water.* On Mac, **Request changes** updates the note. A writing goal started elsewhere keeps the result in that device’s goal on the hub. Check facts and quality before accepting.
- **Turn a clip into a brief**. Select the sparkle icon on a text clip or note and edit the brief before sending it to the Mac’s on-device model.

## Control, routing and usage

- **Saved destinations** in Accounts or browser Settings lets you always send an action from this client to a named machine. Try “On Studio Mac, open Safari” for a one-off request. Only an account’s own devices and specifically granted actions are eligible.
- **Accounts → This Mac · Screen control** is off by default for every account. Allow requests, then use the monitor button or type “Control my Mac” in the linked browser or linked Mac. Someone on the receiving Mac must approve every session.
- **Usage** shows all-time totals for this account and its 250 most recent sessions. Tap the cost below a conversation for details.
- [Control guide](docs/control.md) covers permissions, session expiry, chat-driven agent steps, direct links and limits.

## How Luma works

The hub stores goals and action receipts across restarts. A pending action waits for the target to approve it. An approved Mac-originated plan starts its own Mac timers and saves its own Mac notes automatically. Explicit approval of all listed steps also allows local app launches, window layout, volume, maps and HTTPS navigation. Apple Shortcuts, clipboard writes and remote device actions require their own confirmations. Unanswered requests expire after 24 hours. If an action starts and no receipt arrives for five minutes, Luma reports an uncertain result. Check the device before retrying. Stopping a plan withdraws pending work and leaves completed actions intact. A handoff means an app received the request. The app may still require your input.

**Wait** pauses a routine for up to 24 hours, including across restarts. Set a timer to get a notification and continue immediately. A repeating schedule can run every 5 to 10,080 minutes, daily, on weekdays or weekly. Local times use the saved time zone. Missed runs after sleep coalesce into one catch-up. Active or blocked work prevents overlap. Pausing or removing a schedule stops future launches. To stop an active run, use Goals. Each schedule keeps the last 12 runs.

Writing runs use [Apple’s on-device Foundation Models](https://developer.apple.com/documentation/foundationmodels/generating-content-and-performing-tasks-with-foundation-models) when available on the Mac. You can disable AI in Settings. The built-in parser handles common commands first. The optional model can also answer chat messages and propose supported actions. Generated proposals go through validation and the same confirmation flow. Explicit English word limits such as “under 50 words” trigger up to three revision attempts. If a step cannot finish, Luma pauses for review. It cannot independently browse arbitrary websites, operate every interface, or verify every claim.

## Privacy and limits

- The owner browser dashboard runs on this Mac at loopback port 9043. The private launch link authorizes Mac controls. Keep it private. New launches rotate access. No public website or cloud account is required.
- Pairing enables HTTPS on the selected private IPv4 addresses on TCP port 9044. Existing Wi-Fi and Tailscale clients can coexist. Apps pin the certificate in the one-time link. Unpair lost devices from the sidebar. If the Mac changes address, choose its new interface and reconnect or pair again. Phones do not run a permanent background service.
- The Mac stores a private local file at `~/Library/Application Support/Luma/luma.json`, plus its local certificate, key and an attachments directory. Trust the person who runs this Mac. They can access hub data on disk. The file can contain full request text, receipts, goals and shared clips. It uses local filesystem permissions and is readable by the Mac account. Chat lists are saved separately in the current browser or app. Do not send private secrets to Luma.
- Clipboard history stays within a Luma account. Sharing a device does not grant access to its account’s history. Mobile sharing is explicit. Desktop filters can miss sensitive data. Automatic file capture sends the entire contents of eligible copied files. Turn it off before copying private material. Disabling sync hides existing history. A text command, saved note or goal can keep its own copy longer.
- Clearing history removes finished Mac request receipts and the current client’s chat list. Notes, timers, goals and clips have separate controls. Unpairing removes that device’s goals and schedules from the hub. Saved local notes may remain on the device.

## Build and test

Use Node.js 22.18 or newer. From this folder, `npm ci` installs locked dependencies. For the browser-only development server, run `npm start` and open the private URL printed in your terminal. Quit the menu bar app first to release port 9043. Native controls appear after building the Swift helpers.

```sh
npm ci
npm test
npm run test:ui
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

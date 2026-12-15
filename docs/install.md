# Install Luma v0.4.0

Choose a Mac, Windows PC or Linux computer as your **coordinator**. It keeps account permissions, routes requests and stores results. Keep it awake with Luma running while you use the other devices. You can start with just that computer.

[Public release](https://github.com/kaikoh95/companion-assistant/releases/tag/v0.4.0) · [Checksum list](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/SHA256SUMS) · [Web workspace](https://luma.kaikoh.io/workspace) · [AI installation prompt](#ask-an-ai-assistant-for-help)

## Choose your package

Download the matching named asset from the release. **Verify it before extracting or opening it.** Public downloads work without signing in or connecting to a VPN.

| Computer or phone | Download | Requirements |
| --- | --- | --- |
| [Mac](../mac/README.md) | [Luma-macOS-arm64.dmg](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-macOS-arm64.dmg) · [ZIP](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-macOS-arm64.zip) | Apple silicon, macOS 14 or later |
| [Windows](../windows/README.md) | [Luma-Windows-x64.zip](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Windows-x64.zip) | Windows x64 |
| Linux x64 | [Luma-Linux-x64.tar.gz](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Linux-x64.tar.gz) | Desktop Linux, `uname -m` returns `x86_64` |
| Linux arm64 | [Luma-Linux-arm64.tar.gz](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Linux-arm64.tar.gz) | Desktop Linux, `uname -m` returns `aarch64` |
| [Android](../android/README.md) | [Luma-Android-debug.apk](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Android-debug.apk) | Android 8 or later |
| [iPhone](../ios/README.md) | [Luma-iOS-source.zip](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-iOS-source.zip) | iOS 17 or later, Mac with Xcode 26.1 or later for signing |

Linux packages need kernel 4.18+, glibc 2.28+ and `xdg-open` for automatic browser launch. Desktop packages include their runtimes. The [local build guide](../README.md#build-and-test) covers building from source.

## Use your own browser again

Pairing normally lasts for the current tab and sign-in session. In a Supabase workspace, select **Remember this browser** on a private computer to save an encrypted pairing in that browser profile. Reopen the [workspace](https://luma.kaikoh.io/workspace) and sign in with the same account. Each new browser profile needs its own invitation. Saved pairings and coordinator registrations last up to 30 days and can end sooner if you disconnect or revoke access.

Signing out ends the web session. **Forget this browser** clears the saved copy locally. **Unpair** also asks the coordinator to revoke access. On a lost device, revoke the browser from **Accounts** on the coordinator.

## Verify the download

For the Mac DMG and [app icons](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-App-Icons.zip), save [Luma-Extras-SHA256SUMS](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/Luma-Extras-SHA256SUMS). For all other packages, save [SHA256SUMS](https://github.com/kaikoh95/companion-assistant/releases/download/v0.4.0/SHA256SUMS) from the same release. In the folder containing the package, run the command for your system. Substitute the exact downloaded filename where needed.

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

- **Mac** — Open the DMG, drag Luma to Applications and eject the image. If using the ZIP, unpack it first and move the app to Applications. Open Luma. Closing the window leaves the app running in the menu bar. Choose **Open web dashboard** there for the owner dashboard. Quitting Luma stops the coordinator.
- **Windows** — Extract the whole ZIP to a folder in your Windows profile. Keep `coordinator` beside `Luma.exe`. Open `Luma.exe` and choose **Start coordinator** on the connection screen or in Settings. A browser opens the owner dashboard. Hosting and native app pairing are separate. To use Windows app launches, window positioning or the Windows clipboard, also pair the Windows app with your chosen coordinator.
- **Linux** — Extract the archive into your home directory. Open its `Luma-Linux-x64` or `Luma-Linux-arm64` folder in a terminal. Run `./Luma.sh` as your usual user. Keep the terminal open while hosting. If the dashboard does not open, use the private link printed by the launcher on this computer. Press **Ctrl+C** in that terminal to stop hosting.

Keep the private owner dashboard URL on this computer. It can authorize local actions. To test the setup, open **Machine pool → Set up pool**, name this machine and save. Select it in the composer, send `Note first test`, and approve the text. Look in **Notes** for the result.

## Connect another device

Choose one connection method for each installation. **A portal login, network connection or download alone grants no device access.** Each app or browser profile needs a one-use invitation for a specific account. Add a separate account for each person before pairing. Only link to a coordinator whose administrator you trust.

### Direct Wi-Fi

1. Put the coordinator and the receiving device on the same trusted private network. On the coordinator choose **Accounts → Pair device** for the intended account.
2. Select a reachable private IPv4 address under **Direct connection** and choose **Create pairing code**. Issue one invitation at a time.
3. Within five minutes, scan the code or paste the invitation directly into the receiving app. Keep the entire link private. The installed client verifies the coordinator’s certificate against the invitation.
4. Confirm the account and machine names at both ends. Open the receiving app and send `Set a 5 minute timer` from another device. Check the target, approval and receipt.

Direct pairing supports shared clipboard history and files. Turn on **Clipboard** sync on each participating device in the same account. Start with a short text clip, then try a photo. A device grant to someone else leaves this history private.

### Encrypted Luma sync across networks

Luma sync works without Tailscale. The coordinator and participating clients need internet access. The [self-hosted Luma portal](https://luma.kaikoh.io) handles encrypted messages. The coordinator reads tasks and controls access. The portal can see routing identifiers, network addresses, timing and message sizes.

1. **Connect the coordinator once.** Sign in with Google at [luma.kaikoh.io](https://luma.kaikoh.io), open the [web workspace](https://luma.kaikoh.io/workspace) and choose **Connect coordinator**. In the local dashboard, open **Accounts → Set up Luma sync**, paste the short-lived coordinator code and choose **Connect**.
2. **Invite a client separately.** In **Machine pool → Pair machine**, select the intended account. Choose **Pair app** for an installed client or **Pair web workspace** for a browser. Use the new private invitation within five minutes.
3. **Join from the receiving device.** Enter an app invitation in Luma. For a web workspace, sign in to the portal on the intended browser profile, paste its web invitation under **Join a machine pool** and choose **Join workspace**. A browser can send requests and see results. Installed devices receive the actions.
4. **Verify access.** Check the displayed account, destination name and allowed requests. A member sees other accounts’ machines only after the owner shares them. A newly created account may have an empty device list.

Use the exact portal origin `https://luma.kaikoh.io`. If a previous invitation used a different portal, request a fresh one. Coordinator registration lasts up to 30 days. Check **Manage Luma sync** for expiry. By default the workspace keeps its encrypted pairing in the signed-in tab. On a private device you can [remember a browser profile](#use-your-own-browser-again). Choose **Unpair** to remove the browser from the coordinator. **Disconnect sync** unpairs cloud clients and removes their pending work, goals and schedules. Direct pairings remain connected.

Shared clipboard history and file transfers require a direct connection. An explicit `Copy welcome home` request can still send those words as an action. A paired encrypted web workspace can request a supervised session on an eligible Mac coordinator. See [permissions and approvals](#permissions-and-approvals). Hosting your own portal deployment is covered in [self-hosting](self-hosting.md).

### Optional Tailscale

Use [Tailscale](tailscale.md) when you want a direct private connection across networks, such as file sync away from home. It is optional for local Wi-Fi, public downloads and encrypted Luma sync.

- For installed apps, follow the direct steps using the coordinator’s Tailscale IPv4 address.
- For a direct browser workspace, open **Accounts → Install on another device**, enable private web access and choose **Link browser** for the correct account. Open the private one-time browser link on the intended device. This session is tied to its Tailscale address and can last up to 30 days.
- The optional private installation page uses port 9443 over Tailscale. Anyone allowed to reach it by network policy can download staged builds. Browser restrictions on HTTP may limit clipboard support. The two Linux downloads point to GitHub. For installed apps, direct HTTPS pairing uses port 9044.

## Open the receiving app

- **Windows** — Paste the app invitation into the connection screen and choose **Connect to coordinator**. Use a recognizable PC name. Minimize Luma to keep receiving work.
- **A second desktop dashboard** — Choose **Accounts → Join another coordinator**. Name the machine and paste its app invitation. Use **Open linked workspace** to see that account’s requests. Your local dashboard and data stay separate.
- **Android** — Open the verified APK in Downloads, review the installer and confirm installation yourself. Open Luma and paste or scan the app invitation.
- **iPhone** — Unzip the source on your Mac. Open `ios/Luma.xcodeproj` in Xcode. Choose your signing team for both app and widget. Select your iPhone, run the Luma scheme and pair in the app.

Keep phone apps in the foreground for new requests. If an action times out, check the destination and its activity before sending again.

## Permissions and approvals

| What you want | What to do |
| --- | --- |
| Let another account request specific actions | Choose **Accounts → Share device** and check only the desired actions. Other accounts have no access by default. The receiving device reviews their requests. Revoke the grant to stop new requests. |
| Keep a request on one machine | Name the machine in the request, or use **Saved destinations** for an action on this sender. Conflicting, offline or unavailable saved targets stop the request. |
| Use a less busy machine | Check **Machine pool** for CPU, memory and storage. When an eligible alternative appears, choose the original machine, send to the suggested one or discard the request within two minutes. |
| Approve a suggested note or timer once | Turn on receiving approvals on the destination first. Choose **Approve & run** on the alternative when offered. The destination has one minute to claim it. Ordinary sends still ask for review. |
| Request supervised Mac screen control | On a supported Mac coordinator, open **Accounts**, select the requesting account and allow screen control requests. From its direct or encrypted web workspace, request a session. The Mac user approves each session in the native app for up to five minutes. Either side can stop. |

Receiving pre-approved notes and timers starts **off** and applies only within the same account. Each installation controls its own setting.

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
Help me install Luma v0.4.0 from the public GitHub release at
https://github.com/kaikoh95/companion-assistant/releases/tag/v0.4.0

Identify my operating system and CPU architecture. Confirm the matching
macOS arm64 ZIP, Windows x64 ZIP, Linux x64 or arm64 tar.gz, Android APK
or iOS source ZIP. Ask before downloading, extracting or replacing files.
Compare the package SHA-256 with its entry in that release’s SHA256SUMS.
Stop on a mismatch, missing checksum or operating system warning.
Keep system protections enabled. I will handle signing and permissions.

Help me choose a coordinator or join an existing one. Show me the local
Wi-Fi option, encrypted Luma sync at https://luma.kaikoh.io and optional
Tailscale for a direct connection across networks. Guide me to create an
invitation for the correct account and client type. I’ll enter it myself.
Never request credentials, private URLs or codes. Leave network settings,
device actions, automatic approvals and screen sharing unchanged.
```

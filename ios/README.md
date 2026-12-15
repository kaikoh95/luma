# Luma for iPhone

**iOS is coming soon.** Use the [web workspace](https://luma.kaikoh.io/workspace) on your phone. The instructions below are for developers building from source.

Luma is a SwiftUI client for the [Luma coordinator](../README.md). It requires iOS 17 or later. The Xcode project includes the app, Shortcuts support and a WidgetKit extension. It has no third-party Swift dependencies.

## Development build

The source project uses iPhone app and widget version **1.0.9**, build **10**. Running `./package-ipa.sh` locally creates **Luma-iOS-unsigned.ipa** with an arm64 Release build for iOS 17 or later. Installation requires signing and provisioning **both** the app and the embedded widget with your own team. The widget identifier must be the app identifier plus `.quick`. The simplest way to run on your own phone is to open the source project in Xcode and follow the steps below. Apple explains [development device registration and distribution](https://developer.apple.com/documentation/xcode/distributing-apps-to-your-development-devices).

The unsigned archive supports personal re-signing. It includes the light Luma icon in iPhone 2× and 3× sizes using Apple’s [bundle icon files](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleicons/cfbundleprimaryicon/cfbundleiconfiles). For dark icons or App Store distribution, use Xcode with the full asset catalog and the appropriate signing and distribution workflow.

## Try it

1. Open `Luma.xcodeproj` in Xcode 26.1 or later. For a physical iPhone, select your signing team on both targets. If the identifiers are unavailable, use a unique app bundle identifier and append `.quick` to it for the widget.
2. Run the **Luma** scheme on your iPhone. Use the same Wi-Fi as the coordinator, connect over Tailscale or use a Luma sync invitation. The coordinator owner chooses the network address and your account, then creates a one-use code. Only use an invitation for your account from a coordinator you trust.
3. Scan the code inside Luma or paste the full link. Check the displayed address, tap **Pair iPhone**, and permit Local Network access if asked.
4. Select **This iPhone**, send `Note Green tea`, then wait for the receipt. Open the notes icon to see your note. To try another screen, select a listed device and send a supported request. For example, send `Open Safari` to a Mac with app launching enabled.
5. Add **Ask Luma** manually from the iOS widget gallery. The small widget opens the composer. The medium widget offers **Note**, **5 min** and **Review**. The **Prepare a Luma request** shortcut accepts text and opens a draft. Neither entry point sends or executes anything automatically.


## What pairing allows

On the pairing screen, choose **Review iPhone access** after entering an invitation, or pair directly and open **Devices → iPhone access** later. Set up only the features you want. **Skip for now** leaves your permissions unchanged.

- Paste a link to skip the camera prompt. If you decline Local Network during direct pairing, choose **Open Settings**, enable Local Network for Luma and try again.
- Timer alerts use [notifications](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications). You can use Clock instead.
- Adding a reminder requires [full Reminders access](https://developer.apple.com/documentation/eventkit/accessing-the-event-store). If you decline, you can still save notes in Luma.
- Review or revoke permissions with **Open Settings**. Photos and files use system pickers.
- The coordinator owner can look for optional AI tools under **Settings → Agent settings → Scan this computer**. Clipboard history starts off.

Pair only with a trusted coordinator and account. While Luma is open, devices and signed-in browsers paired to **your account** can send supported commands that run without another prompt. This includes opening HTTPS links and writing text to the clipboard. The operating system may ask for permission. Requests from a different account always require your review.

Luma checks the destination and action when claiming a request. Automatic authorization lasts one minute. Expired requests need manual review. Eligible routines can run unattended after you start or schedule them. Clipboard writes, reminders and Apple Shortcuts are excluded from unattended routines. Screen sessions have a separate consent process on supported Macs.

## Links to screens

Use Luma’s [custom URL scheme](https://developer.apple.com/documentation/xcode/defining-a-custom-url-scheme-for-your-app) from Shortcuts or another app. Luma accepts only the exact spellings below. Links change the visible screen without sending a request, approving an action, changing settings or filling in a draft.

| Link | Paired iPhone |
| --- | --- |
| `luma://open/home` | Home, including incoming requests and activity |
| `luma://open/notes` | Local iPhone notes |
| `luma://open/goals` | Goals |
| `luma://open/usage` | Usage |
| `luma://open/schedules` | Goals → Schedules |
| `luma://open/clipboard` | Clipboard history with its existing sync preference |
| `luma://open/accounts` | Account & sharing |
| `luma://open/devices` or `luma://open/settings` | Devices and connection settings |
| `luma://open/pair` | Devices, keeping the current pairing |

On an unpaired iPhone, the notes link still opens local notes. All other supported screens lead to the pairing form. Luma ignores unknown destinations, extra paths, query strings and fragments. Continue to scan or paste private pairing invitations **inside Luma**. Opening a URL cannot pair or disconnect a device. The widget keeps its separate `lumaquick` links for draft shortcuts and review.

## Account and sharing

Tap your account name on Home or open **Devices → Account & sharing**. The coordinator owner creates, renames and removes accounts. Each installation needs its own invitation. For another person, create a member account and select that account before generating a code.

1. In **Share this iPhone**, choose a different account. Turn on just the actions you want to allow. Tap **Save access** and confirm.
2. Devices in that account will see the owner and name of this iPhone along with its allowed actions. Each incoming request shows who sent it and waits for approval here. **Write to clipboard** allows requests to replace the clipboard after approval. Clipboard history stays within your account.
3. To stop sharing, select the account, tap **Revoke access** and confirm. Already completed actions stay in place.

The device picker lists devices belonging to your account and devices explicitly shared with it. A member may have no coordinator in the picker even when the coordinator is reachable. If your selected device disappears, Luma selects this iPhone.

## Luma sync

Ask your coordinator owner for a Luma sync invitation and pair using the same steps above. Check that the invitation uses `https://luma.kaikoh.io`. If a previous pairing used a different portal, request a fresh invitation. Use the one-time invitation only on the intended phone and keep the entire link private. The coordinator and phone both need internet access. Keep the coordinator running and Luma open on the phone.

The phone uses system HTTPS trust for this exact host. Task requests and responses are also encrypted between the phone and the coordinator. The relay sees a private routing value and network metadata such as timing and message sizes. The coordinator can read task contents. Resource readings travel inside the encrypted foreground refresh.

Luma sync excludes shared clipboard history, attachments and screen control. An explicit text command such as `Copy welcome home` still sends the text as part of your task. For shared history or file transfer, unpair and use a new direct invitation over Wi-Fi or Tailscale. If a Luma sync response is interrupted, check activity and the destination before sending the command again. Luma does not automatically resend it.

## Connecting over Tailscale

When the phone and coordinator are on different networks, [install and connect Tailscale on iOS](https://tailscale.com/docs/install/ios) and connect the coordinator to a network where the phone can reach it. On the coordinator choose the [Tailscale IPv4 address](https://tailscale.com/docs/concepts/tailscale-ip-addresses) for your Luma invitation. Luma accepts the `100.64.0.0/10` range and verifies the same TLS certificate fingerprint used on Wi-Fi. Luma accounts and device approvals apply on either connection.

## Start an agent task

When the coordinator owner enables Agent, a **Chat / Agent** picker appears above the composer. New, empty chats follow **Start new chats in Agent mode** in the coordinator’s Agent settings. Earlier coordinators without this preference start in Chat. Changing the default leaves open chats and drafts in their current mode.

Choose **Agent** and try `Calculate the total of 14.95, 29 and 8.50. Save a breakdown in costs.md and verify the file.` The `Agent: ` prefix also selects Agent for a request. Review the device and provider before sending. Agent can use built-in tools on authorized machines and any enabled connectors. External providers may receive prompts, recent messages and tool results, and charges can continue until the task finishes, stops or gets blocked. Keep private keys, passwords and invitations out of requests.

Files Agent creates belong to the sending device and chat on the coordinator. Ask for the contents in the same chat to see them in a reply. **Steer** keeps the mode of the running task. Check the displayed provider before replacing the instructions.

## Chats, Pause, Continue, Stop and Steer

On a coordinator that supports background chats, Home shows **Chats** and **New chat**. Start a new conversation while another request is running. Select a chat to see its current step, target device or most recent reply. The coordinator keeps working if you leave the app. Return to Luma to sync progress, review a plan or receive a request on this iPhone. Earlier coordinators keep the original send-and-wait behavior.

When your coordinator supports live Agent progress, the open chat shows the two most recent updates and elapsed time when available. This works over a direct connection and Luma sync. Leave Home or put Luma in the background to pause live updates. Reopen the chat to catch up. If the live connection drops, Luma uses its regular status checks.

**Pause** appears between verified Agent steps when the coordinator can keep the work for later. After pausing or a recoverable interruption, open the original chat and tap **Continue**. Review the task, destination, recent verified steps and current provider. Edit the follow-up and tap **Send follow-up** when ready. Closing the review keeps your chat draft and device choice intact. Earlier coordinators may omit the original task. Check the latest result in that chat before continuing.

Continue needs an online machine and current owner access. If you lose the connection while sending, check Chats and Activity before trying again. Luma never sends a follow-up automatically.

**Stop** withdraws work that is still pending. **Steer** opens a separate editor. Check the destination and use **Replace task** to interrupt the current turn and send new instructions. A replacement applies only to the turn you selected. Actions already running on a machine may still finish. Check Activity before repeating them.

The iPhone saves the selected chat ID alongside its pairing ID in protected local storage. It fetches the chat result when you reopen Luma without sending your request again. The coordinator retains recent chat messages for context.

## Usage

Expand **Usage so far** or **Run usage** on Home or in Usage to review the selected chat’s latest Agent turn. Model calls, time, tokens and costs update as the coordinator reports them. Cached tokens are already part of input. Missing prices appear as unknown or as a partial total. Older coordinators may omit this breakdown.

Open **Usage** below the Home composer to see this chat, account totals and up to 250 recent sessions. Requests count even when a command needs no AI. Usage shows measured counts when the provider reports them. The ≈ symbol marks estimates. Missing reports leave the token total partial or unavailable. External charges use the coordinator’s configured rates in USD. Unknown pricing appears as **Unknown**, or **+ unknown** beside a known subtotal. Check the provider’s bill for actual charges.

Check the provider shown in the composer before sending. When **External AI** appears, the coordinator may send prompts, writing briefs and related context to the selected service. This can incur charges. The coordinator owner chooses the service. Local models run on the coordinator without per-token API fees.

Switching targets keeps the same chat. Choose **New chat** on Home or in Usage to start a fresh count while keeping your draft and activity. Pairing again also starts a new count. Account totals stay on the coordinator.

## Goals

Open **Goals → New goal** on the Home screen. For a routine, choose a device and enter up to eight commands on separate lines. For example, try `Note start focus session` and `Set a 25 minute timer`. **Preview steps** saves the plan on the coordinator. Review every step before choosing **Approve plan**. Eligible steps run on your devices in sequence. For requests to this iPhone the same approval card is available in the goal and on Home.

When AI is enabled, choose **AI writing** to draft, check and revise text. A shared clipboard entry has a **Use in a writing brief** action. You can edit it before previewing. The coordinator keeps the draft in the goal. Tap **Copy** for a local copy on your iPhone, check the result and choose **Mark complete**.

A blocked goal explains the issue and offers **Retry this step**. Check for any effects on the destination first. **Stop goal** cancels pending work, while actions already running can finish. Removing a finished goal deletes its plan and drafts. Unpairing this iPhone also removes its goals from the coordinator.

## Schedules

Open **Goals → Schedules** or **Schedule this goal** on a planned, review-ready or completed goal. Give the schedule a name, choose the first run and time zone, then choose once, every 5 to 10,080 minutes, daily, weekdays or weekly. Check the step preview and confirm. This creates a copy of the goal as a template.

Leave the coordinator running. Writing starts automatically. Keep Luma open on receiving devices for automatic runs. New runs appear in **Goals**. The schedule card shows the next local date, time zone and latest result. Pause or resume future runs, choose **Run now** for a manual run, or delete the schedule. Pausing or deleting leaves existing runs intact. Finish or stop an active or blocked run before starting another.

## Clipboard history

Open the clipboard icon and enable **Shared history** separately on each device. The iPhone never reads clipboard contents automatically. Tap the [system Paste button](https://developer.apple.com/documentation/swiftui/pastebutton), review the text and choose **Share**. You can also type text directly. The coordinator holds up to 50 entries per account for 24 hours. Devices on that account with history enabled can see them. Sharing a device with another account does not include clipboard history. The limit per item is 1,800 UTF-16 units. Keep sensitive text out of shared history.

Choose **Files & media** to select a photo, video or file, or explicitly paste an image. Check the name and size, then tap **Share file**. Each attachment can be up to 32 MiB. The 50-item, 24-hour history allows 256 MiB of files per account. Images and videos may include location metadata.

In history, tap the eye to preview supported images or the share icon to use the iOS share sheet and **Save to Files**. Luma only downloads a shared file when you request it. Previews use a thumbnail of the first raster image frame, capped at 600 pixels. Original images over 50 megapixels or 16,384 pixels per side can still be saved. Temporary export files use complete file protection and are removed after sharing or at the next launch.

Tap **Copy** to write a local copy on this iPhone. For files, the clipboard includes the original typed bytes and a suggested filename. Receiving apps choose which formats to accept. Switch history off to hide it on the phone. **Delete for my account** removes the entry from that account’s history. Existing local copies remain.

## What runs on the phone

| Try sending | Result |
|---|---|
| `Set a 5 minute timer` | Starts a Luma countdown with a [local notification](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app). Tap Cancel to stop it. iOS notification preferences and Focus can silence the alert. |
| `Note pick up milk` | Saves a note inside Luma. Swipe a note to delete it. |
| `Copy welcome home` | Writes plain text to this iPhone’s clipboard. |
| `Remind me to call Sam` | Adds an undated reminder to the default list after [Reminders permission](https://developer.apple.com/documentation/eventkit/ekeventstore/requestfullaccesstoreminders(completion:)). |
| `Map Central Park` | Hands a search to Apple Maps through its HTTPS link. |
| `Open https://example.com` | Asks iOS to open the HTTPS link. A receipt confirms the handoff only. |

The floating Luma character reacts to activity and incoming requests. Tap it for a greeting. The animation respects Reduce Motion.

## Connection and data

- Keep the coordinator running. Luma checks for requests in the foreground about every three seconds for direct connections and every eight seconds for Luma sync. iOS can suspend it when backgrounded. Reopen it after a link handoff to sync the result.
- Direct pairing pins the coordinator’s TLS certificate using its SHA-256 digest. Credentials are stored in the device-only Keychain. If the coordinator address changes, activate the new Wi-Fi or Tailscale address on the coordinator and enter that IPv4 address under **Devices** on the phone. Tap **Verify and update** while the new address is active. A changed certificate requires a fresh pairing.
- The coordinator processes requests and holds activity details, including note and clipboard text sent as commands. Notes and queued receipts use iOS file protection. Unpairing preserves saved notes on this iPhone. People using the same installation can read them, including after pairing with another account. If the coordinator is unreachable, forget the coordinator locally and remove the iPhone from the coordinator separately.
- If a direct handoff is interrupted, only the result can retry. A request already claimed for execution will never run again automatically. Check the target device before resending a request with a missing receipt.

## Device resources

If the selected device is near its limit and another permitted device can handle a command, **Choose a device** appears on Home. Check the device and account names before sending. You can keep the original destination, use the suggestion for this request or discard it. The choice expires after two minutes. The device picker stays unchanged. **Send for review** asks the receiving device to approve. **Approve & run** appears only for an eligible alternative in your account. It approves this one request.

To accept **Approve & run** when Luma suggests this iPhone as an alternative, turn on **Devices → Remote approval → Run approved notes and timers**. This setting starts off for every pairing. Only notes and timers from your own account can run this way. Allow one resource update for changes to appear on other devices. Luma must be open to claim an approval within one minute. Expired requests need manual review. Luma never retries a failed action automatically. For timers, allow Luma notifications when prompted.

After a successful foreground sync, Luma sends the paired coordinator a reading at most once every ten seconds. The reading includes [active cores](https://developer.apple.com/documentation/foundation/processinfo/activeprocessorcount) and [physical memory](https://developer.apple.com/documentation/foundation/processinfo/physicalmemory). When system statistics are available, Luma estimates available RAM from free and purgeable pages and CPU usage from changes in system ticks between readings. CPU usage needs two consecutive readings. iOS omits storage because [Apple limits sharing disk capacity](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitypereasons). A failed report does not interrupt other requests.

## Icon artwork

The checked-in light and dark icons are ready to build. To regenerate them, run `python3 ios/Tools/AppIcons.py` from the repository root with Pillow and NumPy installed. The script reads the bundled orb and also refreshes the Android adaptive layers and Play listing icon when the Android client is present.

## Build a device IPA locally

From this iOS source folder on a Mac with Xcode 26.1 or later, run `./package-ipa.sh`. The default output is `.build/Luma-iOS-unsigned.ipa`. The script builds both targets for physical iPhones, checks architecture, app identifiers, versions and Shortcuts metadata, embeds opaque icons and checks for signing and developer metadata. It uses the device SDK, Python 3 and the system image tool. It requires no account or simulator. A maintainer can add `--release` to write the unsigned IPA and a source ZIP into the local `../releases` directory. Both replace any previous copies at those paths.

You can pass a team identifier in the local environment variable `LUMA_DEVELOPMENT_TEAM` for the signed build only. This keeps the team selection out of the public project.

For a private signed development build, first configure your team, app identifiers and existing local provisioning profiles for both targets in Xcode. Run `./package-ipa.sh --signed-local`. This mode uses the normal Xcode asset compiler and verifies both signatures before writing `.build/Luma-iOS-local.ipa`. Keep signed packages private because profiles can include account and device information. If your Mac needs new profiles, you can explicitly add `--allow-provisioning-updates` to let Xcode contact Apple and update signing resources. The script never requests automatic device registration. Signed builds cannot use `--release`.

## Verify from macOS

Install the root Node dependencies first. Run `./ios/check.sh` from the project root for an unsigned arm64 simulator build or `./ios/check.sh iphoneos` for the device SDK. Both verify the registered URL schemes, navigation destinations, malformed links and widget routes. Both also run an isolated test against a temporary loopback coordinator with the real Swift client, including chat recovery, duplicate turn detection, Stop, Steer, offline Luma sync packet validation against the coordinator’s encryption code, resource reports, device choices, remote approval with two test phones, a mismatched certificate check, two-account pairing, per-action sharing, sender identity, revocation, Tailscale address parsing, approval, results, clipboard isolation, byte-for-byte PNG and binary file transfers, routine retries, a writing workflow with a mock writer, weekly schedule creation and controls, cancellation and unpair. The script skips icon catalog compilation when Xcode has no simulator runtime. A regular Xcode build with a runtime includes the catalog.

Verify real Wi-Fi and Tailscale connectivity, camera scanning, Local Network prompts, Photos and Files picking, pasting media, export sheets, signing, [widget links](https://developer.apple.com/documentation/widgetkit/linking-to-specific-app-scenes-from-your-widget-or-live-activity), Shortcuts, native actions and permissions on a real iPhone. The SDK checks run without touching a handset.

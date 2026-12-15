# Luma for iPhone

Luma is a SwiftUI client for the [local Mac hub](../README.md). It requires iOS 17 or later. The Xcode project includes the app, Shortcuts support and a WidgetKit extension. It has no third-party Swift dependencies.

## Try it

1. Open `Luma.xcodeproj` in Xcode 26.1 or later. For a physical iPhone, select your signing team on both targets. If the identifiers are unavailable, use a unique app bundle identifier and append `.quick` to it for the widget.
2. Run the **Luma** scheme on your iPhone. Use the same Wi-Fi as the hub or connect over Tailscale. The Mac hub owner chooses the network address and your account, then creates a one-use code. Only use an invitation for your account from a hub you trust.
3. Scan the code inside Luma or paste the full link. Check the displayed address, tap **Pair iPhone**, and permit Local Network access if asked.
4. Select **This iPhone**, send `Note Green tea`, then tap **Run here**. Open the notes icon to see your note. To try another screen, select a listed device and send a supported request. For example, send `Open Safari` to a Mac with app launching enabled and approve it there.
5. Add **Ask Luma** manually from the iOS widget gallery. The small widget opens the composer. The medium widget offers **Note**, **5 min** and **Review**. The **Prepare a Luma request** shortcut accepts text and opens a draft. Neither entry point sends or executes anything automatically.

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

Tap your account name on Home or open **Devices → Account & sharing**. The hub owner creates, renames and removes accounts on the Mac. Each installation needs its own invitation. For another person, create a member account and select that account before generating a code.

1. In **Share this iPhone**, choose a different account. Turn on just the actions you want to allow. Tap **Save access** and confirm.
2. Devices in that account will see the owner and name of this iPhone along with its allowed actions. Each incoming request shows who sent it and waits for approval here. **Write to clipboard** allows requests to replace the clipboard after approval. Clipboard history stays within your account.
3. To stop sharing, select the account, tap **Revoke access** and confirm. Already completed actions stay in place.

The device picker lists devices belonging to your account and devices explicitly shared with it. A member may have no Mac in the picker even when the hub is reachable. If your selected device disappears, Luma selects this iPhone.

## Connecting over Tailscale

When the phone and Mac are on different networks, [install and connect Tailscale on iOS](https://tailscale.com/docs/install/ios) and connect the Mac to a network where the phone can reach it. On the Mac choose the [Tailscale IPv4 address](https://tailscale.com/docs/concepts/tailscale-ip-addresses) for your Luma invitation. Luma accepts the `100.64.0.0/10` range and verifies the same TLS certificate fingerprint used on Wi-Fi. Luma accounts and device approvals apply on either connection.

## Usage

Open **Usage** below the Home composer to see this chat, account totals and up to 250 recent sessions. Requests count even when a command needs no AI. Model input and output token counts are estimates. Apple Intelligence runs on the Mac with no API fee. Costs appear in USD.

Switching targets keeps the same chat. Choose **New chat** in Usage to start a fresh count while keeping your draft and activity. Restarting Luma or pairing again also starts a new count. Account totals stay on the hub.

## Goals

Open **Goals → New goal** on the Home screen. For a routine, choose a device and enter up to eight commands on separate lines. For example, try `Note start focus session` and `Set a 25 minute timer`. **Preview steps** saves the plan on the Mac. Review every step before choosing **Approve plan**. The destination must approve each action individually. For requests to this iPhone the same approval card is available in the goal and on Home.

On Macs with the local writing model enabled, choose **AI writing** to draft, check and revise text. A shared clipboard entry has a **Use in a writing brief** action. You can edit it before previewing. The Mac keeps the draft in the goal. Tap **Copy** for a local copy on your iPhone, check the result and choose **Mark complete**.

A blocked goal explains the issue and offers **Retry this step**. Check for any effects on the destination first. **Stop goal** cancels pending work, while actions already running can finish. Removing a finished goal deletes its plan and drafts. Unpairing this iPhone also removes its goals from the hub.

## Schedules

Open **Goals → Schedules** or **Schedule this goal** on a planned, review-ready or completed goal. Give the schedule a name, choose the first run and time zone, then choose once, every 5 to 10,080 minutes, daily, weekdays or weekly. Check the step preview and confirm. This creates a copy of the goal as a template.

Leave the Mac hub running. Writing starts automatically. Every device action on an iPhone-created schedule waits for approval at the destination. New runs appear in **Goals**. The schedule card shows the next local date, time zone and latest result. Pause or resume future runs, choose **Run now** for a manual run, or delete the schedule. Pausing or deleting leaves existing runs intact. Finish or stop an active or blocked run before starting another.

## Clipboard history

Open the clipboard icon and enable **Shared history** separately on each device. The iPhone never reads clipboard contents automatically. Tap the [system Paste button](https://developer.apple.com/documentation/swiftui/pastebutton), review the text and choose **Share**. You can also type text directly. The Mac hub holds up to 50 entries per account for 24 hours. Devices on that account with history enabled can see them. Sharing a device with another account does not include clipboard history. The limit per item is 1,800 UTF-16 units. Keep sensitive text out of shared history.

Choose **Files & media** to select a photo, video or file, or explicitly paste an image. Check the name and size, then tap **Share file**. Each attachment can be up to 32 MiB. The 50-item, 24-hour history allows 256 MiB of files per account. Images and videos may include location metadata.

In history, tap the eye to preview supported images or the share icon to use the iOS share sheet and **Save to Files**. Luma only downloads a shared file when you request it. Previews use a thumbnail of the first raster image frame, capped at 600 pixels. Original images over 50 megapixels or 16,384 pixels per side can still be saved. Temporary export files use complete file protection and are removed after sharing or at the next launch.

Tap **Copy** to write a local copy on this iPhone. For files, the clipboard includes the original typed bytes and a suggested filename. Receiving apps choose which formats to accept. Switch history off to hide it on the phone. **Delete for my account** removes the entry from that account’s history. Existing local copies remain.

## What runs on the phone

| Try sending | After approval |
|---|---|
| `Set a 5 minute timer` | Starts a Luma countdown with a [local notification](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app). Tap Cancel to stop it. iOS notification preferences and Focus can silence the alert. |
| `Note pick up milk` | Saves a note inside Luma. Swipe a note to delete it. |
| `Copy welcome home` | Writes plain text to this iPhone’s clipboard. |
| `Remind me to call Sam` | Adds an undated reminder to the default list after [Reminders permission](https://developer.apple.com/documentation/eventkit/ekeventstore/requestfullaccesstoreminders(completion:)). |
| `Map Central Park` | Hands a search to Apple Maps through its HTTPS link. |
| `Open https://example.com` | Asks iOS to open the HTTPS link. A receipt confirms the handoff only. |

The floating Luma character reacts to activity and incoming requests. Tap it for a greeting. The animation respects Reduce Motion.

## Connection and data

- Keep the Mac hub running. Luma checks for requests about every three seconds in the foreground. iOS can suspend it when backgrounded. Reopen it after a link handoff to sync the result.
- Pairing pins the hub’s TLS certificate using its SHA-256 digest. Credentials are stored in the device-only Keychain. If the hub address changes, activate the new Wi-Fi or Tailscale address on the Mac and enter that IPv4 address under **Devices** on the phone. Tap **Verify and update** while the new address is active. A changed certificate requires a fresh pairing.
- The hub processes requests and holds activity details, including note and clipboard text sent as commands. Notes and queued receipts use iOS file protection. Unpairing preserves saved notes on this iPhone. People using the same installation can read them, including after pairing with another account. If the hub is unreachable, forget the Mac locally and remove the iPhone from the Mac separately.
- If handoff is interrupted, only the result can retry. A request already claimed for execution will never run again automatically. Check the target device before resending a request with a missing receipt.

## Verify from macOS

Install the root Node dependencies first. Run `./ios/check.sh` from the project root for an unsigned arm64 simulator build or `./ios/check.sh iphoneos` for the device SDK. Both verify the registered URL schemes, navigation destinations, malformed links and widget routes. Both also run an isolated test against a temporary loopback hub with the real Swift client, including a mismatched certificate check, two-account pairing, per-action sharing, sender identity, revocation, Tailscale address parsing, approval, results, clipboard isolation, byte-for-byte PNG and binary file transfers, routine retries, a writing workflow with a mock writer, weekly schedule creation and controls, cancellation and unpair. The script skips icon catalog compilation when Xcode has no simulator runtime. A regular Xcode build with a runtime includes the catalog.

Verify real Wi-Fi and Tailscale connectivity, camera scanning, Local Network prompts, Photos and Files picking, pasting media, export sheets, signing, [widget links](https://developer.apple.com/documentation/widgetkit/linking-to-specific-app-scenes-from-your-widget-or-live-activity), Shortcuts, native actions and permissions on a real iPhone. The SDK checks run without touching a handset.

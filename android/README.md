# Luma for Android

Luma runs on Android 8.0 or later. Reach the Luma Mac hub over a private Wi-Fi network or Tailscale. The Mac stores requests and their history. The phone polls about every three seconds while Luma is in the foreground.

## Install and pair

1. Open `build/Luma-debug.apk` on your Android device or run `adb -s <device> install -r build/Luma-debug.apk` for a chosen development device. This is a locally signed development build.
2. The Mac owner creates a one-use invitation for your Luma account. For a new member, create a separate account first. Never use an owner invitation for a member. Open the QR with a camera that supports custom links and select **Luma**. You can also paste the entire `luma://pair?…` link into Luma. Keep the invitation private.
3. Give your phone a name, tap **Connect**, confirm the address and intended account with the Mac owner, and tap **Pair**.
4. Open the device chooser. A member sees their own devices and any others explicitly shared with their account. If the Mac is available with app launching enabled, send “Open Safari” and approve it on the Mac. To test on the phone alone, choose **This phone**, send “Note buy coffee” and review the value before approving.
5. Open **•••** for saved notes, **Add home widget**, **Account & sharing**, or disconnect. The Ask Luma widget opens the composer. If the launcher lacks a pin prompt, add it through the home screen’s widget picker.

You can also [share plain text or an HTTPS link](https://developer.android.com/training/sharing/receive) from another app into Luma. The editable draft starts with “Note” or “Open”. Choose the destination and tap **Send** when ready.

Tap the glass character for a greeting. Its blinking, floating and glances use Android’s [animator scale](https://developer.android.com/reference/android/animation/ValueAnimator#areAnimatorsEnabled()) and stop when animations are disabled.

## Screen links

Use these exact links in a shortcut or a message to open Luma. Each opens a screen only. Extra paths, query parameters, fragments and alternate spellings are ignored.

| Link | Screen |
|---|---|
| `luma://open/home` | Home and the existing draft |
| `luma://open/goals` | Goals list |
| `luma://open/schedules` | Schedules list |
| `luma://open/clipboard` | Shared history or its opt-in screen |
| `luma://open/settings` | Notes and settings |
| `luma://open/usage` | Chat and account usage |
| `luma://open/pair` | Connection screen for an unpaired phone |

An unpaired phone shows the connection screen for Goals, Schedules, Clipboard and Usage. Opening a screen never sends a command, approves a request, reads the phone clipboard, enables sharing or changes accounts. A private `luma://pair?…` invitation still requires explicit confirmation.

## Chat usage

Tap the token count below **Goals** and **Clipboard**, or open **••• → Usage**. See requests, AI calls, estimated input and output tokens and USD cost for the current chat and your account. The recent sessions list shows when each session last changed and whether it came from this phone. The hub keeps up to 250 recent sessions. Account totals include older usage.

**New chat** gives future requests a fresh identifier while keeping the draft and activity list. The current chat identifier stays on this installation across app restarts until you start another chat or unpair. A direct command can count as a request with zero AI calls. Estimates come from the Mac hub. Local Apple AI has no per-token charge.

## Accounts and device sharing

Tap the account name at the top of Luma or open **••• → Account & sharing**. Check your name, account role and hub address. The Mac manages names, members and invitations. On Android, choose a different account, toggle the actions it may request on **this phone**, and tap **Save access**. Requests still need your approval. Open **Manage access** to change permissions or **Revoke access** to withdraw them. Revoking cancels pending requests for the withdrawn actions.

Shared targets show both the account and the device. The available actions reflect the grant. A Mac that allows **Open in browser** understands “Open Safari and go to https://example.com”. The receiving device sees the sender’s account and device even for one-way sharing. If a selected device disappears, Luma selects this phone again. A clipboard write permission lets the other account request a write, with approval. It does not grant access to clipboard history.

## Tailscale

Connect the Mac and Android phone through [Tailscale](https://tailscale.com/kb/1079/install-android) and make sure the phone can reach the Mac. When creating the invitation, choose the Mac’s [Tailscale IPv4 address](https://tailscale.com/docs/concepts/tailscale-ip-addresses) in `100.64.0.0/10` (through `100.127.255.255`). Pair with that link for use away from home. A Wi-Fi invitation keeps pointing at its original address. Luma checks the same HTTPS certificate fingerprint on either route. Account permissions are managed inside Luma.

## Goals

Tap **Goals** and **New goal**. Choose **AI writing** for drafting, checking and revising on the Mac, or **Routine** for up to eight actions in order on one target device. A routine works even when on-device intelligence is unavailable. Try “Note afternoon planning” and “Set a 5 minute timer” on separate lines.

**Save preview** stores the plan on the Mac. Read the steps, then tap **Start goal**. Leave the Mac awake with Luma running. Open the goal to see progress. Approve each device action on the receiving screen. For this phone, **Review action** opens the same confirmation as the home screen.

If a step blocks, check the receiving device before confirming **Retry step**. **Stop goal** cancels pending work. An action already running may finish. At review, copy the final draft or read the device receipts, then accept the result. Phone-created drafts stay in their goals. Copy any writing you want to keep before removing a goal or unpairing the phone.

## Schedules

Open a saved preview, a goal ready for review or a completed goal. Tap **Schedule**, name the copy, and set a future date and time in the phone’s time zone. Choose once, every 5 to 10,080 minutes, daily, weekdays or weekly. Tap **Review schedule** to check the exact steps, target devices and first run before tapping **Create**.

Open **Goals → Schedules** to see upcoming runs and the last result, run now, pause, resume or delete. Each run creates a goal on the Mac. Keep the Mac awake with Luma running. Scheduled writing runs automatically, and each Android-created device action still waits for approval on its target. Pausing or deleting future runs leaves existing goals intact. Resolve active or blocked work before trying to run the schedule again.

## Shared clipboard

Tap **Clipboard** and select **Enable on this phone**. Enable sharing separately on your other devices in the same account. Sharing a device across accounts keeps the two histories separate. Tap **Paste** or type up to 1,800 characters, review the text, then tap **Share** to add it to history on the Mac. The Mac keeps the latest 50 entries per account for up to 24 hours. Tap a long entry for its full text, **Copy** for the Android clipboard, or **Delete** to remove that entry across your account. **Disable on this phone** hides the history here. Android never reads your clipboard in the background. Sharing starts off.

Tap **Choose file or media** to open Android’s [system document picker](https://developer.android.com/training/data-storage/shared/documents-files/), or tap **Paste** when your clipboard contains an image or file URI. Check the filename and size before **Share file**. Luma sends one nonempty file up to 32 MiB at a time. Each account can store up to 256 MiB within the 50-item, 24-hour limit.

- **Preview image** samples supported raster images on demand. Luma never launches a downloaded file automatically.
- **Copy** puts a [content URI on Android’s clipboard](https://developer.android.com/develop/ui/views/touch-and-input/copy-paste) for apps that accept files. The private read-only provider serves just the most recently copied file, for up to one hour. Disabling sync or disconnecting invalidates it. Android may evict cached files sooner.
- **Save as** lets you choose a permanent destination. Deleting a history entry leaves copies already downloaded by other devices, saved to storage or placed on a local clipboard.

Choose **Use in AI writing** on a shared text clip to open an editable brief. Shorten it to 1,500 characters if needed. The preview and final draft remain in the goal even if the clip expires.

## Build and test

Run `./build.sh` from this folder with JDK 17 or newer, Android SDK Platform 35 and Build Tools 35.0.0. Set `JAVA_HOME` and `ANDROID_HOME` if needed. The script recognizes Android Studio’s bundled Mac JDK and the default macOS SDK path. It requires no Gradle downloads or external Android libraries. Keep the local signing file in `build/` private and retain it between builds to upgrade the installed app.

For an offline SDK lint pass with the Android command-line tools installed, use `LUMA_LINT=1 ./build.sh`. The custom trust-manager warning concerns the exact self-signed certificate pin used by this local protocol. The integration test deliberately verifies that a different pin cannot consume the invite.

With the parent project’s npm dependencies installed, run `node test/transport.mjs` for a host-JVM integration check against a temporary loopback hub. This checks the Android manifest and all seven navigation links, including rejection of arguments and unknown screens. It also covers chat identity and estimated usage across two conversations, Tailscale address boundaries, HTTPS and certificate pinning, invitation reuse, two accounts, limited sharing, sender details and revocation, clipboard opt-in, text posting, byte-for-byte PNG transfer, Unicode filenames, size checks, removal, polling, sending, claiming once, completion and unpairing. It also exercises the goal runner, ordered approvals, retry, stopping and removal, and all five schedule frequencies. The writing test substitutes fixed responses for the Mac language model.

## Behavior and limits

- Luma saves notes in private app storage and writes approved text to the system clipboard. It hands timers to Clock, map searches to a maps app and HTTPS links to Android. These actions appear when the corresponding handler is installed at pairing time. A handoff receipt means the intent was sent. The receiving app may require another tap.
- All requests, including self-targeted requests, require a reachable Mac and local approval on the target. There is no background polling, accessibility service, continuous screen access, or silent widget installation.
- The phone checks the Mac’s certificate fingerprint before sending data and stores its connection in AES-GCM encrypted preferences using Android Keystore. Unpairing leaves local notes on this phone. Anyone using this installation can see those notes. Clear them before handing off the phone. Clearing local notes does not erase the Mac's request history. To switch networks or replace an unreachable Mac, forget the local connection and remove this phone on the old Mac when available.
- Android [custom deep links](https://developer.android.com/training/app-links/create-deeplinks) can be handled by multiple apps. Choose Luma or use paste. The [launcher controls widget pinning](https://developer.android.com/reference/android/appwidget/AppWidgetManager#requestPinAppWidget(android.content.ComponentName,%20android.os.Bundle,%20android.app.PendingIntent)). Timer handoff uses [AlarmClock](https://developer.android.com/reference/android/provider/AlarmClock#ACTION_SET_TIMER). See [Android Keystore](https://developer.android.com/privacy-and-security/keystore) for the local key model.

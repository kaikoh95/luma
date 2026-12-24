# Luma for Android

[Install with an agent](../docs/mobile.md#install-with-an-agent) · [Build with Gradle](#build-and-test) · [Pair your phone](../docs/mobile.md#connect-and-try-a-task)

The Android development build opens the [Luma workspace](https://luma.kaikoh.io/workspace) by default. The **This phone** tab pairs Android as a task destination. Switching tabs keeps your native connection and the open workspace in place.

## Open your workspace

1. Choose **Continue with kaikoh.io** and sign in. For Google or a passkey, tap **↗** to open a fresh workspace in your browser. Finish there. The app and browser keep separate sign-ins. This build has no native [WebView passkey integration](https://developer.android.com/identity/sign-in/credential-manager-webview).
2. If prompted, unlock your Constellation using a `.lumakey` file from a trusted workspace. Choose **Save browser key** from its account menu, save the file privately and use **Choose key file** on this phone. Only select your own key.
3. Open Chats, Notes, Workflows, Remotes and Settings from the workspace sidebar. Android’s system picker handles uploads and saves supported workspace files, including browser keys, note attachments and diagram exports up to 32 MiB.

Workspace sign-out and native phone pairing are independent. To stop receiving phone tasks, choose **This phone → ••• → Disconnect phone**. Switching to another app pauses native polling, including when you use the external browser.

## Use this phone as a destination

Luma runs on Android 8.0 or later. Connect over private Wi-Fi, Tailscale or a Luma sync invitation. The coordinator stores requests and their history. The phone polls in the foreground about every three seconds on direct connections and every eight seconds for Luma sync.

## Install and pair a local development build

1. Install the locally signed APK from [Build and test](#build-and-test) on your own phone. Open **This phone**.
2. The coordinator owner creates a one-use invitation for your Luma account. For a new member, create a separate account first. Never use an owner invitation for a member. Open the QR with a camera that supports custom links and select **Luma**. You can also paste the entire `luma://pair?…` link into Luma. Keep the invitation private.
3. Give your phone a name, tap **Connect**, confirm the address and intended account with the coordinator owner, and tap **Pair**.
4. Open the device chooser. A member sees their own devices and any others explicitly shared with their account. If a Mac is available with app launching enabled, send “Open Safari” and check the result. To test on the phone alone, choose **This phone**, send “Note buy coffee” and check your local notes.
5. Open **•••** for saved notes, **Add home widget**, **Account & sharing**, or disconnect. The Ask Luma widget opens the composer. If the launcher lacks a pin prompt, add it through the home screen’s widget picker.

You can also [share plain text or an HTTPS link](https://developer.android.com/training/sharing/receive) from another app into Luma. The editable draft starts with “Note” or “Open”. Choose the destination and tap **Send** when ready.

Tap the glass character for a greeting. Its blinking, floating and glances use Android’s [animator scale](https://developer.android.com/reference/android/animation/ValueAnimator#areAnimatorsEnabled()) and stop when animations are disabled.


## What pairing allows

Choose **Review phone access** during setup or **••• → Phone access** later. This shows which [Android apps](https://developer.android.com/guide/components/intents-common) can handle timers, maps and HTTPS links. If a handler is missing, install a compatible app through Google Play or choose another device. Luma checks again during foreground sync.

### Find on-device AI

Choose **This phone → Check on-device AI** during setup, or **••• → Phone access → Check on-device AI** after pairing. The ML Kit build checks [Gemini Nano through Android AICore](https://developers.google.com/ml-kit/genai/prompt/android/get-started). If AICore offers a download, choose **Download Gemini Nano** on Wi-Fi. On supported devices, update Android and AICore through Google Play if needed, then check again.

When the model is available, the owner can choose the phone and send a single line such as **Ask device AI Suggest a short title for my travel notes**. Keep Luma in the foreground. The device returns text and any reported token counts to the coordinator. Model-generated requests require owner review. A failed device request stays on that route. Ordinary chats use your configured provider. No additional Luma subscription is required. Your provider’s rates and limits apply. Find providers on the coordinator under **Settings → Luma intelligence → Scan this computer**.

Use your camera app to scan the invitation or paste it into Luma. You can skip adding a widget or enabling clipboard history. To share a file, use the [system picker](https://developer.android.com/training/data-storage/shared/documents) and confirm the selected item. You can cancel or choose another file if access is denied.

Pair only with a trusted coordinator and account. While Luma is open, devices and signed-in browsers paired to **your account** can send supported commands that run without another prompt. This includes opening HTTPS links and writing text to the clipboard. The operating system may ask for permission. Requests from a different account always require your review.

Luma checks the destination and action when claiming a request. Automatic authorization lasts one minute. Expired requests need manual review. Eligible routines can run unattended after you start or schedule them. Clipboard writes, reminders and Apple Shortcuts are excluded from unattended routines.

### Phone previews in chat

When paired as the owner, open **This phone**. Choose **Share task previews** or **Not now**. You can change this later under **•••**. The choice applies to this pairing until you turn it off or disconnect. For eligible tasks sent from your computer or web workspace, the originating chat shows the phone’s Luma task card and elapsed time. The card excludes commands, replies and other apps. Tap **Stop** in the preview strip to turn off this option.

Sharing an app or the display requires a separate request in chat. On your phone, check the viewer’s name and choose **Share screen** or **Decline**. Allow notifications so the stop button stays available. Choose what to share in the [Android screen capture prompt](https://developer.android.com/media/grow/media-projection) each session. On Android 14 and later the system can offer a single app window. Sharing the entire screen can reveal notifications and other private information.

While sharing, the chat receives temporary images about once a second. Luma captures no audio and gives the viewer no touch or keyboard control. Sharing can continue across apps and turns in that chat. Tap **Stop sharing** in Luma or the notification to end it. Locking your phone or losing the connection also ends sharing.

## Screen links

Use these exact links in a shortcut or a message to open Luma. Each opens a screen only. Extra paths, query parameters, fragments and alternate spellings are ignored.

For a workspace page, use `luma://open/workspace/` followed by a page name. For example, `luma://open/workspace/remotes/desktops` opens **Remotes → Desktops**. The same links work on iOS and Android, even before pairing. The workspace may ask you to sign in.

- Chat and planning pages include `chat`, `chats`, `notes`, `notes/new`, `goals`, `schedules` and `workflows`.
- Device pages include `remotes` and `remotes/browsers` (both open Desktops), `remotes/desktops`, `clipboard`, `advanced` and `constellation`.
- Account and setup pages include `usage`, `settings`, `account`, `history` and `install`.

| Link | Screen |
|---|---|
| `luma://open/workspace` | Workspace home |
| `luma://open/chats` | Workspace chats |
| `luma://open/notes` | Workspace Notes |
| `luma://open/workflows` | Workspace Workflows |
| `luma://open/remotes` or `luma://open/remotes/browsers` | Remote desktops |
| `luma://open/remotes/desktops` | Remote desktops |
| `luma://open/constellation` | Workspace Constellation |
| `luma://open/account` | Workspace account |
| `luma://open/home` | Home and the existing draft |
| `luma://open/goals` | Goals list |
| `luma://open/schedules` | Schedules list |
| `luma://open/clipboard` | Shared history or its opt-in screen |
| `luma://open/settings` | Notes and settings |
| `luma://open/usage` | Chat and account usage |
| `luma://open/pair` | Connection screen for an unpaired phone |

An unpaired phone shows the connection screen for Goals, Schedules, Clipboard and Usage. Opening a screen never sends a command, approves a request, enables sharing or changes accounts. If you already enabled copied item sync, returning to Luma can sync the current item. A private `luma://pair?…` invitation still requires explicit confirmation.

## Chat tasks

When Agent is enabled for the owner, choose **Chat** or **Agent** above the message field. Check the provider and destination before sending. External providers can receive task data and charge for usage. In **Agent**, try “Calculate 18% of 120”. You can still type `Agent:` at the start of a request. Remove that prefix to return to your selected mode before sending.

The coordinator’s **Start new chats in Agent mode** preference applies to new, empty chats. Older coordinators default to Chat. The phone remembers recent mode choices for this pairing. Moving a draft preserves its mode. **Steer** shows the mode and provider before you confirm. To steer with another mode, switch before tapping **Steer**.

On a coordinator with chat sessions, a request can keep running when you leave the app. Keep the coordinator awake. Android checks for updates while open and retrieves the latest reply for the selected chat when you return. It never resends a request to recover the response. Actions that need this phone still need the app open.

When the coordinator supports live Agent updates, the owner’s selected chat shows the latest stage, machine and elapsed minutes when available. Updates work over direct pairing and encrypted Luma sync. They pause when you switch chats, open another screen or leave the app. Progress is temporary. The final reply comes from the coordinator’s record for that turn. Older coordinators keep the ordinary refresh schedule.

Use **Chats** beside the usage count to switch to another conversation or start a new one. The list shows the task state, destination, date and a short identifier. The phone remembers the selected chat and destination, and reads task summaries and the latest reply from the coordinator. It keeps no extra transcript on the phone.

While a task is queued, working or waiting, enter new instructions and tap **Steer**. Check the destination and confirm to replace the current task. **Stop** asks the coordinator to end that task. An action already running on a device may still finish. Check its receipt before sending it again. Plans and completed drafts remain available in **Goals** for review. Older coordinators keep the original Send button and usage tracking.

When the coordinator has verified work and Agent is between steps, the owner can tap **Pause** to keep that progress. **Continue** opens a review of the latest eligible turn in that chat, including the original chat target, current provider, recent steps and original task when available. Review the instructions, edit the follow-up and tap **Send** to start another Agent turn. The coordinator keeps the original routing and verified work. Your message draft stays in place. After an interruption, check the latest chat before trying again. An ordinary **Stop** ends the task without offering Continue.

## Chat usage

Tap **Usage so far** or **Run usage** in the Agent card for a breakdown of the latest turn. Open a different chat to see its own latest turn. Model calls, time, tokens and costs update as the coordinator reports them. Cached tokens are already part of input. Missing prices appear as unknown or as a partial total. Older coordinators may omit this breakdown.

Tap the token count below **Goals** and **Clipboard**, or open **••• → Usage**. See requests, AI calls, input and output tokens and USD cost for the current chat and your account. The recent sessions list shows when each session last changed and whether it came from this phone. The hub keeps up to 250 recent sessions. Account totals include older usage.

**New chat** gives future requests a fresh identifier while keeping the draft and activity list. The current chat identifier stays on this installation across app restarts until you start another chat or unpair. A direct command can count as a request with zero AI calls. Usage shows measured counts when the provider reports them. The ≈ symbol marks estimates. Missing reports leave the token total partial or unavailable. External charges use the coordinator’s configured rates in USD. Unknown pricing appears as **Unknown**, or **+ unknown** beside a known subtotal. Check the provider’s bill for actual charges.

Check the provider shown in the composer before sending. When **External AI** appears, the coordinator may send prompts, writing briefs and related context to the selected service. This can incur charges. The coordinator owner chooses the service. Local models run on the coordinator without per-token API fees.

## Accounts and device sharing

Tap the account name at the top of Luma or open **••• → Account & sharing**. Check your name, account role and coordinator address. The coordinator manages names, members and invitations. On Android, choose a different account, toggle the actions it may request on **this phone**, and tap **Save access**. Requests still need your approval. Open **Manage access** to change permissions or **Revoke access** to withdraw them. Revoking cancels pending requests for the withdrawn actions.

Shared targets show both the account and the device. The available actions reflect the grant. A Mac that allows **Open in browser** understands “Open Safari and go to https://example.com”. The receiving device sees the sender’s account and device even for one-way sharing. If a selected device disappears, Luma selects this phone again. A clipboard write permission lets the other account request a write, with approval. It does not grant access to clipboard history.

## Luma sync

Ask your coordinator owner for a Luma sync invitation and pair using the same steps above. Check that the invitation uses `https://luma.kaikoh.io`. If a previous pairing used a different portal, request a fresh invitation. Use the one-time invitation only on the intended phone and keep the entire link private. The coordinator and phone both need internet access. Keep the coordinator running and Luma open on the phone.

The phone uses system HTTPS trust for this exact host. Task requests and responses are also encrypted between the phone and the coordinator. The relay sees a private routing value and network metadata such as timing and message sizes. The coordinator can read task contents. Resource readings travel inside the encrypted foreground refresh.

With an up-to-date coordinator, Luma sync supports shared clipboard history, file transfer and phone previews. If a response is interrupted, check activity and the destination before sending the command again. Luma does not automatically resend it.

## Tailscale

Connect the coordinator and Android phone through [Tailscale](https://tailscale.com/kb/1079/install-android) and make sure the phone can reach the coordinator. When creating the invitation, choose the coordinator’s [Tailscale IPv4 address](https://tailscale.com/docs/concepts/tailscale-ip-addresses) in `100.64.0.0/10` (through `100.127.255.255`). Pair with that link for use away from home. A Wi-Fi invitation keeps pointing at its original address. Luma checks the same HTTPS certificate fingerprint on either route. Account permissions are managed inside Luma.

## Goals

Tap **Goals** and **New goal**. Choose **AI writing** for drafting, checking and revising with the selected model, or **Routine** for up to eight actions in order on one target device. A routine works even when AI is unavailable. Try “Note afternoon planning” and “Set a 5 minute timer” on separate lines.

**Save preview** stores the plan on the coordinator. Read the steps, then tap **Start goal**. Leave the coordinator awake with Luma running. Open the goal to see progress. Eligible steps run on your devices in sequence. For this phone, **Review action** opens the same confirmation as the home screen.

If a step blocks, check the receiving device before confirming **Retry step**. **Stop goal** cancels pending work. An action already running may finish. At review, copy the final draft or read the device receipts, then accept the result. Phone-created drafts stay in their goals. Copy any writing you want to keep before removing a goal or unpairing the phone.

## Schedules

Open a saved preview, a goal ready for review or a completed goal. Tap **Schedule**, name the copy, and set a future date and time in the phone’s time zone. Choose once, every 5 to 10,080 minutes, daily, weekdays or weekly. Tap **Review schedule** to check the exact steps, target devices and first run before tapping **Create**.

Open **Goals → Schedules** to see upcoming runs and the last result, run now, pause, resume or delete. Each run creates a goal on the coordinator. Keep the coordinator awake with Luma running. Scheduled writing starts automatically. Keep Luma open on receiving devices for automatic runs. Pausing or deleting future runs leaves existing goals intact. Resolve active or blocked work before trying to run the schedule again.

## Shared clipboard

Open **This phone → Clipboard → Enable on this phone**. Enable sharing separately on other devices in your account. Each account has its own history. Tap **Paste** or type up to 1,800 characters, review the text, then tap **Share**. The coordinator stores shared items according to your account’s retention setting. Tap a long entry to read it, **Copy** to use it here or **Delete** to remove it from shared history. **Disable on this phone** hides history and turns off automatic sharing here.

Automatic sharing starts off for every pairing. Two independent choices are available in Clipboard.

- **Sync copied text** shares new plain text. Luma skips known sensitive patterns such as passcodes, pairing links and URLs with query strings.
- **Sync copied images and files** shares one file at a time with a known size and an [explicit Android read grant](https://developer.android.com/reference/android/content/Context#checkUriPermission(android.net.Uri,%20int,%20int,%20int)). Luma skips local paths, its own copies and inaccessible items.

Luma checks the [Android clipboard](https://developer.android.com/reference/android/content/ClipboardManager#getPrimaryClip()) only while focused. When you return from another app, only the latest eligible item copied within the past hour can sync. Luma skips items [marked sensitive](https://developer.android.com/develop/ui/views/touch-and-input/copy-paste), but filters can miss private content. Keep automatic sharing off for manual review. Use **Paste** or **Choose file or media** if automatic sharing skips an item.

Tap **Choose file or media** to open Android’s [system document picker](https://developer.android.com/training/data-storage/shared/documents-files/), or tap **Paste** when your clipboard contains an image or file URI. Check the filename and size before **Share file**. Luma sends one nonempty file up to 32 MiB at a time. Each account can store up to 256 MiB. Luma sync transfers files in encrypted chunks and verifies the SHA-256 digest before offering the download.

- **Preview image** samples supported raster images on demand. Luma never launches a downloaded file automatically.
- **Copy** puts a [content URI on Android’s clipboard](https://developer.android.com/develop/ui/views/touch-and-input/copy-paste) for apps that accept files. The private read-only provider serves just the most recently copied file, for up to one hour. Disabling sync or disconnecting invalidates it. Android may evict cached files sooner.
- **Save as** lets you choose a permanent destination. Deleting a history entry leaves copies already downloaded by other devices, saved to storage or placed on a local clipboard.

Choose **Use in AI writing** on a shared text clip to open an editable brief. Shorten it to 1,500 characters if needed. The preview and final draft remain in the goal even if the clip expires.

## Device resources

If the selected device is near its limit and another permitted device can handle a command, **Choose a device** appears on Home. Check the device and account names before sending. You can keep the original destination, use the suggestion for this request or discard it. The choice expires after two minutes. The device picker stays unchanged. **Send for review** asks the receiving device to approve. **Approve & run** appears only for an eligible alternative in your account. It approves this one request.

To accept **Approve & run** when Luma suggests this phone as an alternative, turn on **••• → Remote approval → Turn on**. This setting starts off for every pairing. Only notes and timers from your own account can run this way. Allow one resource update for changes to appear on other devices. Luma must be open to claim an approval within one minute. Expired requests need manual review. Luma never retries a failed action automatically. Clock may still ask you to confirm a timer.

After a successful foreground sync, Luma sends the paired coordinator a reading at most once every ten seconds. When available, it includes [active core count](https://developer.android.com/reference/java/lang/Runtime#availableProcessors()), [total and available memory](https://developer.android.com/reference/android/app/ActivityManager.MemoryInfo) and [total and available space on the app’s storage volume](https://developer.android.com/reference/android/os/StatFs). Android [restricts CPU load counters](https://developer.android.com/reference/android/os/HardwarePropertiesManager#getCpuUsages()), so Luma omits CPU load. A failed report does not interrupt other requests.

## Launcher artwork

The adaptive launcher uses a translucent character, gradient background and a monochrome vector for themed icons. The 512-pixel Play listing image lives in `store/Luma.png`. Run `python3 ios/Tools/AppIcons.py` from the repository root with Pillow and NumPy installed to regenerate the color artwork for both mobile platforms.

## Build and test

Use JDK 17 or 21, [Gradle 8.13](https://gradle.org/releases/) and the [Android SDK command-line tools](https://developer.android.com/tools/sdkmanager). Set `JAVA_HOME` and `ANDROID_HOME` to the installed JDK and SDK. From this directory, with the tools on your PATH, run

```sh
sdkmanager "platforms;android-35" "build-tools;35.0.0" "platform-tools"
./build.sh
gradle assembleDebug
apk=build/gradle/outputs/apk/debug/Luma-debug.apk
"$ANDROID_HOME/build-tools/35.0.0/apksigner" verify "$apk"
adb -s "$DEVICE_ID" install -r "$apk"
```

Set `DEVICE_ID` to the intended device from `adb devices`. The first Gradle build fetches Android Gradle Plugin 8.10.1 and ML Kit GenAI Prompt 1.0.0. Subsequent builds can use `gradle --offline assembleDebug` once the dependencies are cached.

The standalone `./build.sh` uses the installed SDK directly and creates `build/Luma-debug.apk` without ML Kit. It also creates a local development signing key. Running this first lets Gradle reuse the same key for both APKs. Keep `build/local-debug.jks` private and retain it between builds to upgrade the installed app. Neither APK is a store release.

Run `node test/workspace.mjs` with the project’s Playwright Chromium installed to check browser key, note attachment and diagram downloads under the workspace content policy. Use a supported physical device to test AICore discovery and generation. The host suite uses a simulated phone response.

With the parent project’s npm dependencies installed, run `node test/transport.mjs` for a host-JVM integration check against a temporary loopback coordinator. The test exercises delayed replies, recovery by chat and turn ID, steering, stopping and rejection of stale instructions. It checks the Android manifest and all navigation links, including rejection of arguments and unknown screens. It also covers offline Luma sync packet validation against the coordinator’s encryption code, resource reports, device choices, remote approval with two test phones, chat identity and estimated usage across two conversations, Tailscale address boundaries, HTTPS and certificate pinning, invitation reuse, two accounts, limited sharing, sender details and revocation, clipboard opt-in, text posting, copied item filtering, screen request scope and expiry, relay chunk offsets, cancellation and SHA-256 checks, byte-for-byte PNG transfer, Unicode filenames, size checks, removal, polling, sending, claiming once, completion and unpairing. It also exercises the goal runner, ordered approvals, retry, stopping and removal, and all five schedule frequencies. The writing test substitutes fixed responses for the coordinator language model.

## Behavior and limits

- Luma saves notes in private app storage and writes approved text to the system clipboard. It hands timers to Clock, map searches to a maps app and HTTPS links to Android. These actions appear as the corresponding handlers become available. A handoff receipt means the intent was sent. The receiving app may require another tap.
- All requests, including self-targeted requests, require a reachable coordinator. Luma polls for tasks in the foreground. Only an approved screen share can keep sending frames after you switch apps. Luma uses no accessibility service and always asks before adding a widget.
- For direct pairing the phone checks the coordinator’s certificate fingerprint before sending data. It stores both direct and Luma sync connections in AES-GCM encrypted preferences using Android Keystore. Unpairing leaves local notes on this phone. Anyone using this installation can see those notes. Clear them before handing off the phone. Clearing local notes does not erase the coordinator's request history. To switch networks or replace an unreachable coordinator, forget the local connection and remove this phone on the old coordinator when available.
- Android [custom deep links](https://developer.android.com/training/app-links/create-deeplinks) can be handled by multiple apps. Choose Luma or use paste. The [launcher controls widget pinning](https://developer.android.com/reference/android/appwidget/AppWidgetManager#requestPinAppWidget(android.content.ComponentName,%20android.os.Bundle,%20android.app.PendingIntent)). Timer handoff uses [AlarmClock](https://developer.android.com/reference/android/provider/AlarmClock#ACTION_SET_TIMER). See [Android Keystore](https://developer.android.com/privacy-and-security/keystore) for the local key model.

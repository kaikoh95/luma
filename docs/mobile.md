# Use Luma on a phone

Open the [workspace](https://luma.kaikoh.io/workspace) in a browser to manage your paired machines. To make the phone itself a destination, build the native app and pair it. The phone can receive tasks even when it has no local AI.

## Install a personal build

Both clients are in this repository. Use your own signing identity. The release downloads cover desktop computers.

| Device | Build and sign | Check what is available |
| --- | --- | --- |
| [iPhone](../ios/README.md) · iOS 17+ | On a Mac, open `ios/Luma.xcodeproj` in Xcode 26.1+. Select your team for **Luma** and **LumaQuick**, choose your iPhone and run **Luma**. With a [free Apple Account](https://developer.apple.com/help/account/basics/about-your-developer-account/), use **Personal Team** and reinstall every seven days. | Choose **Review iPhone access** during pairing or **This iPhone → Devices → iPhone access** later. |
| [Android](../android/README.md) · Android 8+ | Open `android/` in Android Studio and run on your phone. Alternatively, [build with Gradle and install with adb](../android/README.md#build-and-test). The Gradle build includes ML Kit. The lightweight `build.sh` build uses coordinator AI only. | Choose **Review phone access** during pairing or **This phone → ••• → Phone access** later. |

## Update the phone app

Update your main computer first. Then build the app from the 1.0.0 source and install it over the one on the phone, with the same signing team or key. Do not remove the old app first, which keeps its data and pairing. After [a move or an opened backup](move-coordinator.md), pair the phone again.

## Install with an agent

Connect your phone by USB to a computer you trust. In the Luma app or portal, start a **New chat** as the owner. Below the message box, choose the Mac the phone is plugged into, and pick a [native agent on that Mac](agent-cli.md#native-agents-on-mac) as the model for the chat. The Mac must host agent chats and the agent needs permission to use its build tools. If those options are unavailable, use a local coding agent on the connected computer.

- **iPhone** requires a Mac with Xcode. Trust the Mac, enable [Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device) when prompted and select your signing team yourself.
- **Android** also works with a local coding agent on Windows or Linux. Enable [USB debugging](https://developer.android.com/studio/run/device) and approve the connected computer on the phone.

If a device prompt appears, review it on that device. For example, review **Allow** on the Mac and **Trust** on the iPhone. Then return to the chat and ask it to check the connection again. A separate card to **Approve** may appear for a [supported device check](agent-cli.md#codex-command-reviews) or installation.

Copy this request into the chat. If the task ends while waiting, ask it to recheck the phone and continue.

```text
Help me install Luma on the phone plugged into this computer. Check which device is connected and which build tools are available. Ask me to choose if there is more than one phone.

Use the Luma project in https://github.com/kaikoh95/luma and follow docs/mobile.md. For iPhone, use Xcode to build the app and widget with my configured team. For Android, build the debug APK with Gradle and install it with adb on the selected phone only.

Confirm the phone and ask before installing or replacing an app. Leave sign-in, signing choices, device trust, permissions and pairing to me. Keep existing app data. Verify the installed version, then guide me through pairing and checking available actions and on-device AI.
```

## Connect and try a task

1. Keep Luma open on your main computer. In **Machines → +**, create an invitation for your account. For another person, [invite them](sharing.md#invite-someone), then choose **More → Add an installed app** on their page.
2. Open **This iPhone** or **This phone**. Scan the invitation or paste the private pairing link. Check the coordinator and account before confirming. Keep the app in the foreground while receiving tasks.
3. Check the available actions on the phone. Allow the permissions you want. On Android, install a compatible handler for a missing action through Google Play. Check again after changing permissions or installing an app.
4. From a desktop or the portal, choose the phone in a new chat. Try **Note buy coffee** or **Set a 5 minute timer**. Check the destination and result. Phones perform supported actions through their operating systems. Remote desktop control is available for supported computers.
5. Sign in under **Workspace** to use chats, Notes, workflows, Desktops and settings on the phone. Pairing the phone and signing into the workspace are independent. Signing out leaves the phone paired. Disconnect it in the native device settings to stop receiving tasks.

## Sync copied items

1. Open **Clipboard** on the paired phone. On iPhone, turn on **Shared history**. On Android, tap **Enable on this phone**. This works with both direct pairing and encrypted Luma sync.
2. Choose **Sync copied text**, **Sync copied images and files**, or both. These switches start off and apply only to this pairing. Leave them off to share individual items manually.
3. Copy one image or file, then return to Luma. Allow pasting if prompted. Open **Clipboard** on another enabled device or in the linked portal, which updates by itself. Choose an item to copy or download it.

Luma checks the latest accessible copy while the app is active. It can miss earlier copies made while you were away. [Android limits clipboard access to the focused app](https://developer.android.com/about/versions/10/privacy/changes#clipboard-data). [iOS reports clipboard changes when Luma becomes active](https://developer.apple.com/documentation/uikit/uipasteboard/changecount). If an app supplies only a link, a private item or multiple files, use **Files & media** on iPhone or **Choose file or media** on Android.

Keep private content out of shared history. The coordinator keeps items for 90 days by default. Text is limited to 1,800 characters. Files can be up to 32 MiB each, with 256 MiB per account. Turning off sync leaves previous copies on the coordinator until you delete them or they expire.

## See a phone task in chat

Enable **Share task previews** on your paired owner phone to show the current task panel above the composer in the originating desktop or portal chat. This setting lasts for the pairing. It shares the task status only.

For a live view, request screen sharing in that chat and accept on the phone. Choose what to share in the system prompt. The same session can continue across chat turns. Use **Stop** on the phone or **Stop sharing** in chat. An interruption, lock or lost connection can end the session. Each new session needs approval.

- Android uses the [system screen sharing prompt](https://developer.android.com/media/grow/media-projection#user-consent).
- iPhone builds using Xcode 26 share Luma while it stays in the foreground. The [full-display picker](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-on-ios) requires both Xcode 27 and iOS 27 or later.

Screen sharing is view-only. The coordinator keeps preview frames in memory briefly and leaves them out of chat history and model input. Luma can perform actions that the phone advertises, such as setting timers. Other apps and system prompts may require your touch.

## Discover on-device AI

- **iPhone** checks [Apple Intelligence](https://support.apple.com/121115) through [Foundation Models](https://developer.apple.com/documentation/foundationmodels) on supported devices running iOS 26 or later. Enable it in Settings and let iOS prepare the model. Tap **Check again**.
- **Android** checks [Gemini Nano through AICore](https://developers.google.com/ml-kit/genai/prompt/android/get-started). Choose **Check on-device AI**. If a download is available, choose **Download Gemini Nano** and wait for the readiness check.

When your paired phone reports a ready model, **This phone’s AI** appears in the model picker of your chats. It answers each message on its own, without the chat before it, attached files or references. You can also send **Ask device AI Suggest a title for my travel notes**: Luma’s model handles that message and asks the phone. Review any proposed action separately. If the phone is unavailable, select another model.

Without phone AI, a provider on your coordinator can plan tasks for the phone. Luma uses your own providers. Your provider’s rates and limits apply. No extra Luma subscription is required.

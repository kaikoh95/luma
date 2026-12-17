# Use Luma on a phone

Open the [workspace](https://luma.kaikoh.io/workspace) in a browser to manage your paired machines. To make the phone itself a destination, build the native app and pair it. The phone can receive tasks even when it has no local AI.

## Install a personal build

Both clients are in this repository. Use your own signing identity. The release downloads cover desktop computers.

| Device | Build and sign | Check what is available |
| --- | --- | --- |
| [iPhone](../ios/README.md) · iOS 17+ | On a Mac, open `ios/Luma.xcodeproj` in Xcode 26.1+. Select your team for **Luma** and **LumaQuick**, choose your iPhone and run **Luma**. With a [free Apple Account](https://developer.apple.com/help/account/basics/about-your-developer-account/), use **Personal Team** and reinstall every seven days. | Choose **Review iPhone access** during pairing or **This iPhone → Devices → iPhone access** later. |
| [Android](../android/README.md) · Android 8+ | Open `android/` in Android Studio and run on your phone. Alternatively, [build with Gradle and install with adb](../android/README.md#build-and-test). The Gradle build includes ML Kit. The lightweight `build.sh` build uses coordinator AI only. | Choose **Review phone access** during pairing or **This phone → ••• → Phone access** later. |

## Install with an agent

Connect your phone by USB to a computer you trust. In the Luma app or portal, start a **New chat** as the owner. Select the Mac the phone is plugged into and choose a [native agent on that Mac](agent-cli.md#native-agents-on-mac) in **Chat settings**. The Mac must host agent chats and the agent needs permission to use its build tools. If those options are unavailable, use a local coding agent on the connected computer.

- **iPhone** requires a Mac with Xcode. Trust the Mac, enable [Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device) when prompted and select your signing team yourself.
- **Android** also works with a local coding agent on Windows or Linux. Enable [USB debugging](https://developer.android.com/studio/run/device) and approve the connected computer on the phone.

If a device prompt appears, review it on that device. For example, review **Allow** on the Mac and **Trust** on the iPhone. Return to **Chats → Needs you** and choose **I’ve done this · Continue** to recheck the connection. A separate **Approve once** request may appear for a [supported device check](agent-cli.md#codex-command-reviews) or installation.

Copy this request into the chat. If an older client ends the task while waiting, ask it to recheck the phone and continue.

```text
Help me install Luma on the phone plugged into this computer. Check which device is connected and which build tools are available. Ask me to choose if there is more than one phone.

Use the Luma project in https://github.com/kaikoh95/luma and follow docs/mobile.md. For iPhone, use Xcode to build the app and widget with my configured team. For Android, build the debug APK with Gradle and install it with adb on the selected phone only.

Confirm the phone and ask before installing or replacing an app. Leave sign-in, signing choices, device trust, permissions and pairing to me. Keep existing app data. Verify the installed version, then guide me through pairing and checking available actions and on-device AI.
```

## Connect and try a task

1. Keep Luma open on your main computer. In **Machines → +**, create an invitation for your account. Use a separate invitation for each person.
2. Open **This iPhone** or **This phone**. Scan the invitation or paste the private pairing link. Check the coordinator and account before confirming. Keep the app in the foreground while receiving tasks.
3. Check the available actions on the phone. Allow the permissions you want. On Android, install a compatible handler for a missing action through Google Play. Check again after changing permissions or installing an app.
4. From a desktop or the portal, choose the phone in a new chat. Try **Note buy coffee** or **Set a 5 minute timer**. Check the destination and result. Phones perform supported actions through their operating systems. Remote desktop control is available for supported computers.
5. Sign in under **Workspace** to use chats, Notes, workflows, Remotes and settings on the phone. Pairing the phone and signing into the workspace are independent. Signing out leaves the phone paired. Disconnect it in the native device settings to stop receiving tasks.

For shared clipboard history, use a direct Wi-Fi or Tailscale connection and enable sharing for each device on your account. Use the phone’s paste and share controls for private text. Native Luma sync supports explicit commands such as **Copy welcome home**. Use the direct connection for native clipboard history and file transfers.

## Discover on-device AI

- **iPhone** checks [Apple Intelligence](https://support.apple.com/121115) through [Foundation Models](https://developer.apple.com/documentation/foundationmodels) on supported devices running iOS 26 or later. Enable it in Settings and let iOS prepare the model. Tap **Check again**.
- **Android** checks [Gemini Nano through AICore](https://developers.google.com/ml-kit/genai/prompt/android/get-started). Choose **Check on-device AI**. If a download is available, choose **Download Gemini Nano** and wait for the readiness check.

When your paired phone reports a ready model, select it in **Chat settings** or send **Ask device AI Suggest a title for my travel notes** to the phone. Your coordinator relays the question and answer. Review any proposed action separately. If that model becomes unavailable, select another provider to continue.

Without phone AI, a provider on your coordinator can plan tasks for the phone. Luma uses your own providers. Your provider’s rates and limits apply. No extra Luma subscription is required.

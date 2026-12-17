# Use Luma on a phone

Open the [workspace](https://luma.kaikoh.io/workspace) in a browser to manage your paired machines. To make the phone itself a destination, build the native app and pair it. The phone can receive tasks even when it has no local AI.

## Install a personal build

Both clients are in this repository. Use your own signing identity. The release downloads cover desktop computers.

| Device | Build and sign | Check what is available |
| --- | --- | --- |
| [iPhone](../ios/README.md) · iOS 17+ | Open `ios/Luma.xcodeproj` in Xcode 26.1 or later. Select your [signing team](https://developer.apple.com/support/compare-memberships/) for Luma and the widget, choose your device and run. An unsigned IPA needs signing and provisioning before installation. | Choose **Review iPhone access** during pairing or **This iPhone → Devices → iPhone access** later. |
| [Android](../android/README.md) · Android 8+ | In `android/`, use `gradle assembleDebug` for a [locally signed](https://developer.android.com/studio/publish/app-signing) development APK with ML Kit. The lightweight `build.sh` build uses coordinator AI only. | Choose **Review phone access** during pairing or **This phone → ••• → Phone access** later. |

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

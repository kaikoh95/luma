# Install Luma

Anyone can [download Luma from GitHub Releases](https://github.com/kaikoh95/companion-assistant/releases/latest). No VPN or GitHub sign-in is needed. Your Mac hosts your account and device connections. Installing a copy gives you no access to anyone else’s Mac.

## 1. Choose a package

Start with the Mac hub, then install the other apps you want to use. Use the named assets below in the **Assets** section of the release.

| System | Download | After verification |
| --- | --- | --- |
| Apple silicon, macOS 14 or later | [Mac ZIP](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-macOS-arm64.zip) | Unzip and move Luma.app to Applications. Open it and look for the dashboard and menu bar icon. |
| Windows x64 | [Windows ZIP](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-Windows-x64.zip) | Extract the ZIP to its own directory under your user profile. Open Luma.exe. The runtime is included. |
| Android 8 or later | [Development APK](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-Android-debug.apk) | Open the APK in Downloads. Review the installer details yourself, then open Luma. |
| iPhone with iOS 17 or later | [iOS source project](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-iOS-source.zip) | On a Mac with Xcode 26.1 or later, unzip and open `ios/Luma.xcodeproj`. Choose a signing team for the app and widget. Select your iPhone and run the Luma scheme. See the [iOS guide](../ios/README.md). |
| Browser on the hub Mac | Included with the Mac app | In the Luma menu bar, choose **Open web dashboard**. Keep the private launch URL on this Mac. |

These are development packages. macOS uses an ad hoc signature without Apple notarization, Windows is unsigned and Android uses a development signing key. iOS requires your own signing identity. Stop if the operating system blocks installation. Keep system protections enabled. The [build guide](../README.md#build-and-test) covers local builds.

## 2. Verify before opening

Download [SHA256SUMS](https://github.com/kaikoh95/companion-assistant/releases/latest/download/SHA256SUMS) from the same release as the package. Compare the whole digest with the exact filename. If the file is missing or the digest differs, stop.

On a Mac, run this in the download directory, substituting your filename.

```sh
shasum -a 256 Luma-macOS-arm64.zip
```

On Windows, use PowerShell.

```powershell
Get-FileHash -Algorithm SHA256 .\Luma-Windows-x64.zip
```

For Android, verify the APK with a trusted local checksum tool or on a computer before transferring it to the phone.

## 3. Pair using trusted Wi-Fi

1. Connect both machines to a trusted private network where they can reach each other. Keep the Mac awake with Luma running.
2. On the hub Mac, open **Accounts**. For another person, create a separate account. Choose **Pair device** on the intended account, select the Mac’s private Wi-Fi address and create a fresh code.
3. Within five minutes, scan or paste the single-use invitation directly into the receiving app. On a second Mac choose **Accounts → Join another Mac**.
4. Confirm the device and account on the hub. To share a machine with another account, choose **Share device** and grant specific actions. Screen control starts off and requires its own approval. See [control and usage](control.md).

GitHub distributes the software. It never routes commands or pairs devices. Remote browser profiles currently require the [optional Tailscale connection](tailscale.md). Without it, use the dashboard on your Mac or the installed apps on your private network.

## Ask an AI assistant for help

Copy this text or [download the versioned prompt](https://github.com/kaikoh95/companion-assistant/releases/latest/download/Luma-AI-prompt.txt). Keep private invitations, passwords and access codes out of the conversation.

```text
Help me install Luma from the public GitHub release at
https://github.com/kaikoh95/companion-assistant/releases/latest

Identify my platform. Choose the named macOS arm64 ZIP, Windows x64 ZIP,
Android APK or iOS source ZIP. Confirm compatibility before making changes.
Compare its SHA-256 with SHA256SUMS from the same release before opening it.
Stop on a mismatch, missing checksum or operating system warning.
Do not bypass system protections. Let me handle signing and permissions.
Check that Luma launches. For pairing, guide me to use Accounts → Pair device
on the hub Mac and its private Wi-Fi address. I will enter the invitation
in the receiving app myself. Do not ask me for codes or credentials.
Do not change network settings, expose the hub or start a control session.
```

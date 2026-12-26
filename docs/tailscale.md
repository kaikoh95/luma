# Use Luma privately over Tailscale

Keep the hub Mac awake with Luma and Tailscale running. No public DNS, public certificate, Tailscale Serve, Funnel, exit node or router changes are needed.

## 1. Connect each device

Install [Tailscale](https://tailscale.com/download) on every device, including the hub and any browser-only device. Check for **Connected**.

| Device | Tailscale setup |
| --- | --- |
| [Mac](https://tailscale.com/docs/install/mac) | Install the standalone app, follow the VPN setup prompts and sign in. |
| [Windows](https://tailscale.com/docs/install/windows) | Run the installer. Open Tailscale in the system tray and choose **Log in**. |

**Your own devices** can use the same Tailscale login and Luma account. Once they share a Tailscale network, go straight to **Get the installer**.

**Another person on a separate network** signs in with their own account. Never exchange credentials.

1. **Owner** — Find the hub Mac in [Machines](https://login.tailscale.com/admin/machines). Choose **… → Share → Copy invite link**, leave **Reusable link** off and send it privately.
2. **Recipient** — Accept the share. Both sides need the Owner, Admin or IT admin role on their own networks. Before using links, confirm both see the same [Tailscale IPv4 address](https://tailscale.com/docs/concepts/tailscale-ip-addresses) for the Mac.
3. **Owner** — [Invite them](sharing.md#invite-someone) in **Luma → Constellation → People**. [Machine sharing](https://tailscale.com/docs/features/sharing) can expose other services on the Mac under existing network rules. Share only with trusted people.

## 2. Get the installer

On the hub, open **Settings → Install Luma → Private network options**. Enable private access. **Set up Tailscale** lets you choose the recipient and platform, then **Copy steps** or **Copy AI prompt**. You can send these before the recipient connects to Tailscale. If the recipient has Tailscale already, choose **Copy install link**. Send it privately. Recipients open the copied URL, which looks like `http://100.x.y.z:9443/install`.

Anyone with access to TCP 9443 can download builds. [Tailscale encrypts traffic between devices](https://tailscale.com/docs/concepts/tailscale-encryption). [Browsers may warn about HTTP](https://tailscale.com/docs/secure-networks) or limit clipboard access and downloads. Keep browser and OS protections enabled.

For a native app, select your platform and download the build. Expand the filename with the shield icon and compare its SHA-256 with the downloaded file before opening. Stop on a mismatch or blocked installation.

- **Second Mac** — Unzip Luma and move it to your Applications folder. Press **Pair**.
- **Windows** — Extract the ZIP and open `Luma.exe`.
- **Phone browser** — Open the [web workspace](https://luma.kaikoh.io/workspace).
- **Browser** — Skip the download and request a browser invite.

## 3. Pair privately

On the hub, open **Constellation**. For another person, open them under **People**, then choose **More → Add an installed app**. For your own computer, choose **Pair → More options → Phone app** at the top. Leave each invite displayed until used. Only the latest invite works, once within five minutes.

- **Installed apps** — Choose **More options**, select the Tailscale address under **Direct connection** and choose **Create private link**. [Paste the invitation in the receiving app](install.md#open-the-receiving-app). Apps use TCP 9044 and automatically verify the hub certificate.
- **Browser** — Choose **More options → Link browser → Create browser invite**. Open that private invitation in a trusted browser and choose **Connect this browser**. The profile can stay signed in for up to 30 days.

The owner dashboard stays on loopback TCP 9043. Open a person under **People** to tick the machines they may use. Each request requires approval on the receiving device. To end access, unpair in Luma and [revoke the machine share](https://tailscale.com/docs/features/sharing#revoke-an-invite) separately.

## Optional AI setup help

On the development Mac, `npm run setup:export` verifies the private macOS and Windows ZIP listings against the local release checksums. It writes a PDF and four text files to `setup/` outside the download directory. The text files include the setup guide, a general AI prompt and a prompt for each ZIP. They contain the hub’s private address and no pairing invitation. Keep all five files private and regenerate them when the address or packages change.

Replace the placeholders below with your platform and the numeric installer link. Use a trusted assistant. Keep all invitations and codes out of chat.

```text
Guide me through setting up Luma on [platform] over Tailscale.
My private installer page is http://100.x.y.z:9443/install
Help me sign in to Tailscale myself and open that page on my device.
If I need someone else's Mac, explain how to accept their one-use machine share.
Help me verify the download and follow the platform instructions.
Leave pairing to me. Never ask for invitations, credentials or codes.
Do not change network policy, publish services, configure DNS or certificates,
or bypass system warnings.
```

# Share a device with another Luma account

Each person needs their own membership. **My computer** grants owner access, including shared clipboard history. Keep those invitations for your own computers.

If you want Sam to set timers on your Mac, [invite Sam as a member](#pair-then-grant-access), then grant just that action. Sam’s chats, notes and clipboard stay separate. Member chats and notes live on the host computer. Removing the membership deletes their chats and the files in them, and that notebook.

## Connect to the coordinator

For access across networks, [link your main computer to Luma sync](install.md#encrypted-luma-sync-across-networks). For a direct connection, use one of these networks without a portal account.

- **Same Wi-Fi**. Connect both devices to a private network that allows them to reach each other. Select the main computer’s Wi-Fi address when pairing.
- **Same Tailscale network**. Connect both devices to Tailscale and select the main computer’s [Tailscale IPv4 address](https://tailscale.com/docs/concepts/tailscale-ip-addresses) when pairing. The address is in `100.64.0.0/10`. Luma checks the hub’s HTTPS certificate fingerprint on either route. An existing Wi-Fi invitation still points to the Wi-Fi address.
- **Different Tailscale networks**. In Tailscale’s Machines list, you can share just the hub Mac with Sam using a single-use invitation. Sam accepts with his own Tailscale identity. Both sides need an Owner, Admin or IT admin role. This shares the machine with the named user. Tagged devices on Sam’s side cannot use the share. Review both networks’ access policies and limit Sam’s access to the hub’s Luma service on TCP port 9044. Broader rules can expose other services. [Tailscale’s machine sharing guide](https://tailscale.com/docs/features/sharing) covers these restrictions and revocation.

The laptop initiates connections, so the default Tailscale quarantine can stay in place. Compare the Mac’s address on both sides. If Tailscale assigns Sam a different address because of a conflict, Luma’s generated invitation may be unusable on that route. Use another reachable network. Keep the Mac awake and Luma running.

## Download Luma

Open the [public installation guide](install.md) for GitHub downloads, release checksums and pairing on trusted Wi-Fi. Downloading an app grants no account access.

## Optional private installer over Tailscale

On your main computer, open **Settings → Install Luma → Private network options**. Choose **Set up Tailscale** for instructions, or **Enable private web access → Copy install link** to share an installer privately. Use **Link browser** for a separate private browser invitation. This browser profile can stay signed in for up to 30 days. [Tailscale guide](tailscale.md)

Restrict TCP 9443 to trusted devices. A connection to that port permits downloading installers. Native pairing and action traffic use TCP 9044. The administrator dashboard remains on loopback 9043. Luma binds the browser service directly to the Mac’s verified numeric Tailscale address. [Tailscale encrypts traffic between nodes](https://tailscale.com/docs/how-to/set-up-https-certificates). Browsers can limit HTTP features and display a warning. Luma does not request public certificates or publish a DNS name. Keep [Funnel](https://tailscale.com/docs/features/tailscale-funnel) off for this service. An [exit node](https://tailscale.com/docs/features/exit-nodes) is unnecessary.

## Pair, then grant access

On your main computer, open **Constellation → People → Add member**. Enter Sam’s name and choose **Add member**. For an existing member, choose **Add a computer** on their row. Check the selected name before creating an invitation.

| How Sam connects | What you choose |
| --- | --- |
| Installed app through Luma sync | **Create member code** on the main computer. From the linked owner portal, choose **Constellation → Add a computer → Someone else’s computer**, select Sam and choose **Create invitation**. |
| Installed app on your private network | On the main computer, open **More options**, choose the Wi-Fi or Tailscale address under **Direct connection**, then **Create private link**. |
| Web portal | On the main computer, choose **More options → Pair web workspace**. Send Sam the private web link. |

You can also open **Add a computer → More options → Someone else’s computer** on the main computer and choose Sam. Each invitation works once for five minutes. Keep it open until Sam connects. Use a separate invitation for each app and web workspace.

- **Installed app** — Sam [enters the pairing code or private link](install.md#open-the-receiving-app) on the new computer.
- **Web portal** — Sam signs in with his own account, pastes the web link under **Pair your workspace** and chooses **Pair workspace**. If he already has a workspace, he opens **Settings → Link another Constellation** first. The first signed-in account to redeem the link claims it.

A member’s requests go to a model that runs on your main computer. Installed AI programs and your other computers are never used for them. Without such a model, Luma says so.

Members start without access to your computers. Under **People**, select **Manage access** on Sam’s row. Choose your Mac, select **Set a timer** and choose **Save access**. Review Sam’s requests on the receiving Mac. Access in the other direction requires Sam’s separate grant. [Screen and terminal permissions](control.md)

## Privacy and removal

Trust the hub administrator. The Mac stores household data, including requests, drafts and shared clipboard text and attachments. Members can see the account directory. Each account’s linked portal can read synced clips from its own installed devices while those senders have sync enabled. Sharing a machine leaves this history private. A clipboard write from a different account needs approval. People using a receiving device may see its notes and activity.

Under **People**, open the existing grant and choose **Revoke** to withdraw the actions and cancel affected pending requests. Work already running may finish. Removing a member disconnects their devices and removes their chats and the files in them, notes, goals, schedules, grants and shared clipboard history. Copy needed drafts first. Revoke the Tailscale machine share separately to remove that network access.

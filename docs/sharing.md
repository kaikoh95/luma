# Share a device with another Luma account

Mira wants Sam to request a timer on her Mac from his laptop. Sam needs a way to reach Mira’s Mac, a Luma account there and permission to request timers. Each is a separate choice.

Use a different Luma account for each person. A sender paired to Mira’s own account can run supported commands immediately on her machines. Sam’s separate account needs a specific grant and Mira reviews each request on the destination.

## Connect to the coordinator

For encrypted access across networks, use [Luma sync](install.md#encrypted-luma-sync-across-networks). Mira registers the coordinator and creates a **Pair app** or **Pair web workspace** invitation for Sam’s account. Sam signs in to the portal with his own identity to link a web workspace. They can also choose one of these direct connections.

- **Same Wi-Fi**. Connect both devices to a private network that allows them to reach each other. Select the Mac’s Wi-Fi address when pairing.
- **Same Tailscale network**. Connect both devices to Tailscale and select the Mac’s [Tailscale IPv4 address](https://tailscale.com/docs/concepts/tailscale-ip-addresses) when pairing. The address is in `100.64.0.0/10`. Luma checks the hub’s HTTPS certificate fingerprint on either route. An existing Wi-Fi invitation still points to the Wi-Fi address.
- **Different Tailscale networks**. In Tailscale’s Machines list, Mira can share just the hub Mac with Sam using a single-use invitation. Sam accepts with his own Tailscale identity. Both sides need an Owner, Admin or IT admin role. This shares the machine with the named user. Tagged devices on Sam’s side cannot use the share. Review both networks’ access policies and limit Sam’s access to the hub’s Luma service on TCP port 9044. Broader rules can expose other services. [Tailscale’s machine sharing guide](https://tailscale.com/docs/features/sharing) covers these restrictions and revocation.

The laptop initiates connections, so the default Tailscale quarantine can stay in place. Compare the Mac’s address on both sides. If Tailscale assigns Sam a different address because of a conflict, Luma’s generated invitation may be unusable on that route. Use another reachable network. Keep the Mac awake and Luma running.

## Download Luma

Open the [public installation guide](install.md) for GitHub downloads, release checksums and pairing on trusted Wi-Fi. Downloading an app grants no account access.

## Optional private installer over Tailscale

Follow the [private setup guide](tailscale.md) for machine sharing or [review the control permissions](control.md). On the host Mac use **Settings → Machine pool → Install on another device → Set up Tailscale** to copy instructions or the AI prompt. Return to **Install on another device**. Enable its private web endpoint, copy the install link and open that link from another machine on Tailscale. The download page shows the builds available on the Mac. A second Mac joins through **Settings → Machine pool → Join another coordinator**. Paste the primary Mac’s one-use app invite there. For a browser profile, use a separate **Link browser** invitation. Browser sign-in expires after 30 days and can be revoked from Accounts.

Restrict TCP 9443 to trusted devices. A connection to that port permits downloading installers. Native pairing and action traffic use TCP 9044. The administrator dashboard remains on loopback 9043. Luma binds the browser service directly to the Mac’s verified numeric Tailscale address. [Tailscale encrypts traffic between nodes](https://tailscale.com/docs/how-to/set-up-https-certificates). Browsers can limit HTTP features and display a warning. Luma does not request public certificates or publish a DNS name. Keep [Funnel](https://tailscale.com/docs/features/tailscale-funnel) off for this service. An [exit node](https://tailscale.com/docs/features/exit-nodes) is unnecessary.

## Pair, then grant access

1. On the Mac, Mira opens **Settings → Machine pool → Add pool member** and creates Sam’s local account.
2. In **Pair machine**, she selects Sam’s account and the reachable address. She gives Sam the private QR or link. This passwordless invitation works once for five minutes. A new invitation replaces the previous one. Each installation receives its own credential. Keep owner invitations private.
3. Mira selects **Share device**, chooses her Mac, selects Sam and allows timers only. Sam can now request “Set a 5 minute timer” on Mira’s Mac. Mira sees the requesting account and device and can approve or decline.
4. For the reverse direction, Sam must separately grant Mira access to a specific action on his own paired machine. Each direction needs its own permission.

## Privacy and removal

Trust the hub administrator. The Mac stores household data, including requests, drafts and shared clipboard text and attachments. Members can see the account directory. Each account’s linked portal can read synced clips from its own installed devices while those senders have sync enabled. Sharing a machine leaves this history private. A clipboard write from a different account needs approval. People using a receiving device may see its notes and activity.

Revoke a device grant to withdraw actions and cancel affected pending requests. Work already running may finish. Removing a member disconnects their devices and removes their goals, schedules, grants and shared clipboard history. Copy needed drafts first. Revoke the Tailscale machine share separately to remove that network access.

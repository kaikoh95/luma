# Share your Luma with another person

Invite them by email. They sign in with that address and get their own membership: their own chats, notes and clipboard, the machines you ticked and, unless you choose **Off**, your notes, Universes and workflows. **My computer** grants owner access, including shared clipboard history. Keep those invitations for your own computers.

[Invite someone](#invite-someone) · [What they can reach](#what-they-can-reach) · [Privacy and removal](#privacy-and-removal)

## Invite someone

Your main computer needs to be [linked to Luma sync](install.md#encrypted-luma-sync-across-networks). Open **Constellation → People → Invite** on it, or in the linked owner portal.

1. Enter their email address.
2. Tick the **Machines** they may use. Nothing is ticked at first.
3. Choose **Off**, **Can view** or **Can edit** for your notes, Universes and workflows. **Can view** is selected at first.
4. Switch **Screen and terminal** on if they may ask for your screen.
5. Choose **Send invitation**.

The link works once, for seven days, and only for that address. They open it and sign in. If the email cannot be sent, Luma shows the link and **Copy link** so that you can send it yourself. **Resend** makes a new link and ends the earlier one. **Cancel invitation** withdraws it. Up to 10 invitations can wait at once. A portal that sends mail needs [four settings](../supabase/README.md#invitations-by-email).

The portal vouches for the email address. Its operator could do so falsely, as with standard links, so use a [portal you trust](self-hosting.md).

**Installed apps** are added separately. Open the person, then **More → Add an installed app**, and send them the code or private link. It works once for five minutes. They [enter it on the new computer](install.md#open-the-receiving-app).

## What they can reach

Select a person under **People** to change any of this, then choose **Save**.

**AI on a ticked machine runs as your user there and can read files on it.** That covers your projects and documents, SSH keys, browser data, and the history, memory, tools and connected services of your AI programs. On the main computer it also covers Luma’s database and saved keys: they are encrypted, but in the present Mac builds the key is a file beside them that the same user can read. **Off** for your notes hides them from Luma’s pages, search and tools, not from AI on a ticked machine. Leave the main computer unticked for people you would not hand your laptop to.

- **Machines.** They can use AI on a ticked machine and run everyday actions there, such as timers, links and apps.
- **Can view.** They read your notes, workflows, goals and schedules, and their chats and search can read your Universes. **Universes** in their web workspace lists your entries, to read only. Your chats, drafts and clipboard stay yours.
- **Can edit.** They also change them, under your name. Synced [Universes](universe.md) stay view only. They cannot run or start a workflow. A step they changed asks you before it runs, and a schedule they changed stays paused until you turn it on.
- **Screen and terminal.** They can ask for a screen on a ticked machine. Somebody at that computer still presses **Allow**. The terminal is available inside an allowed session only. [Screen and terminal permissions](control.md)

Settings, providers, keys, connections, people and updates are never open to them. A person added before this version keeps their earlier rights until you open their page and choose **Save**.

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

## Privacy and removal

Trust the hub administrator. The Mac stores household data, including requests, drafts and shared clipboard text and attachments. Members can see the account directory. Each account’s linked portal can read synced clips from its own installed devices while those senders have sync enabled. Using a machine leaves this history private. A clipboard write from a different account needs approval. People using a receiving device may see its notes and activity.

**Access** on a person’s page cuts them off at once and keeps your choices. Turning it on again needs no new invitation. It cannot take back what they already read or what their browser copied. Their browser drops its copy when it next hears that access is off.

**Remove** disconnects their devices and deletes their own chats and the files in them, notes, goals, schedules, grants and shared clipboard history. Copy needed drafts first. Revoke a Tailscale machine share separately to remove that network access.

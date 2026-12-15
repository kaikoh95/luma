# Share a Linux desktop

Linux screen assistance is optional and requires someone at the desktop. A paired account must have permission to request a session. Each session also needs approval in Luma on the receiving desktop and a fresh system sharing grant.

1. Start the coordinator as your normal user from the unlocked local Wayland session. Use a single monitor. Close private work and focus a regular app window.
2. In the coordinator's screen access settings, allow the account that will ask for help. Check the requester and account on the incoming request before approving it.
3. In the desktop's sharing dialog, choose the monitor and allow keyboard and pointer control. Decline if any part is unexpected. A helper window shows who is connected and has a **Stop sharing** button. Keep it visible.
4. Stop sharing before entering private information or handling system prompts. You can also stop from the dashboard. Sharing expires within five minutes of opening the system request. A new session needs new approval.

The viewer sees **the whole selected monitor**, including notifications. They can click, scroll, type one line at a time and send Return, Escape, Tab, Backspace or arrow keys. Reviewed key, text and scroll plans require a separate opt-in. Linux does not offer named button presses or automated app tasks. Key support depends on the desktop and keyboard layout. Check the result before repeating any action.

On a linked Linux desktop, an approved owner screen session also allows the owner to see tmux session names. Choosing **Allow tmux attachment** lets the viewer [use the active pane inside Luma](install.md#attach-to-an-existing-tmux-session), even when it is off screen. Keep a regular app focused on the host. Opening a separate terminal window can end screen sharing.

The helper uses the [RemoteDesktop](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html) and [ScreenCast](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) portals in one session. It requests no persistent grant or clipboard access. It passes bounded JPEG previews and input over local pipes to Luma, opens no network listener and stores no frames or keystrokes. The existing Luma connection carries the screen to the approved viewer.

## If sharing is missing or stops

- The coordinator needs a local user session recognized by [systemd-logind](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.login1.html), standard per-user Wayland and session bus sockets, and one display with matching portal and desktop dimensions. Headless, SSH, root, X11 and unattended service launches are unsupported.
- The distribution must provide `/usr/bin/python3` with PyGObject and introspection for GTK 3, GDK 3, Gio, AT-SPI 2 and GStreamer 1.0. The PipeWire and GStreamer installation must include `pipewiresrc`, `videorate`, `videoconvert`, `videoscale`, `queue`, `jpegenc` and `appsink`. The desktop portal backend must support both keyboard and pointer control, absolute motion and monitor capture. A screenshot-only backend is insufficient.
- Accessibility support must already be enabled. The helper checks focus and roles through AT-SPI without reading field values. A missing or ambiguous focus, password field, terminal, dialog, unresponsive app or overly complex accessibility tree can end the session. Screen lock, a monitor change, closing the sharing window or losing the connection also ends sharing. These checks depend on what the desktop and apps report. They cannot identify every private field or notification.
- Restart the coordinator from the local graphical session after its dependencies become available. If the desktop cannot grant a session, keep screen sharing off. Luma has no fallback to unattended capture or privileged input.

The automated checks in `tests/linux-screen.test.js` exercise mock pipes and synthetic session, focus and input records. They never open a real desktop session. Compatibility with a particular compositor and portal backend still needs local verification.

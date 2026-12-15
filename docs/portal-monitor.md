# Monitor the Luma portal on macOS

This optional check is for the Mac running the [self-hosted portal](self-hosting.md). The existing web and tunnel agents already start at login and use launchd’s KeepAlive setting to recover from exits. The monitor checks for a running service that has stopped responding.

## Install and inspect

Run these commands as the portal’s logged-in Mac user, from the repository root. Install both portal agents first. The monitor uses macOS Command Line Tools’ Python 3 and the system sandbox. It needs no npm package, API key or new Cloudflare access.

~~~sh
bash -n scripts/portal-monitor-macos.sh
python3 -I -B tests/portal-monitor.test.py
./scripts/portal-monitor-macos.sh install
./scripts/portal-monitor-macos.sh status
~~~

Installation creates a separate user LaunchAgent named `io.kaikoh.luma.portal.monitor`. It runs once at login and approximately every minute while the user is logged in and the Mac is awake. The original launch agents, portal deployment, tunnel settings and DNS are left alone. The Mac still needs power and network connectivity. See [Apple’s guide to per-user agents](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html).

Status shows which agents are loaded and the last completed sample. Wait a few seconds after installation for the first sample. A loaded agent with an old timestamp may be stalled. A healthy web check reports `ready`. The tunnel reports `ready` or `public-ready`. Status itself only reads local information.

## Recovery rules

| Observation | Response |
| --- | --- |
| Web agent or tunnel missing its running process | Defer to launchd. An intentionally unloaded job stays unloaded. |
| Three consecutive failed homepage checks over the private Unix socket | Recheck the PID and socket. Ask launchd to restart only the web agent if it still fails. Tunnel checks wait for web recovery. |
| Four consecutive disconnected tunnel samples | Require a healthy private socket and a working Internet check on every sample. Recheck the tunnel PID and socket before restarting only the tunnel. |
| Unconfirmed connectivity, an ambiguous response or a changed process | Discard the failure streak and wait. |

Samples must be 45–150 seconds apart with a consistent process and failure type. Each service gets **one restart attempt per outage**, recorded before invoking launchd. Two consecutive healthy samples release the lock. A separate 15-minute cooldown applies between attempts, including failed attempts. A persistent failure needs operator attention. Check the private service logs on the Mac. A restart can interrupt in-flight work, so check coordinator Activity before retrying a request.

## Probes and privacy

- The web check sends a header-only HTTP request over the portal’s existing Unix socket. It never calls sign-in or task endpoints.
- The tunnel check finds the loopback listener owned by the exact tunnel process and checks [Cloudflare’s local readiness endpoint](https://developers.cloudflare.com/api/tooling/tunnels/ready/). A 503 with zero active connections indicates disconnection under [cloudflared’s readiness logic](https://github.com/cloudflare/cloudflared/blob/master/metrics/readiness.go).
- If local readiness is unavailable, the fallback sends a cookie-free HTTPS HEAD request to the Luma homepage. It follows no redirects. Only 502, 503, 504, 521–524 and 530 count as failures. A 200 indicates public reachability and cannot establish which connector answered.
- After a negative tunnel check the monitor verifies a TLS connection to Cloudflare at 1.1.1.1 on port 443. It sends no HTTP request on that connection. Both external checks expose the host’s outward-facing IP to Cloudflare. A network blocking that TLS handshake prevents automatic tunnel restarts.
- The monitor has a separate sandbox. Its only portal data access is the Unix socket. It keeps local timestamps, process IDs, counters and outcomes under `~/Library/Application Support/LumaPortal/monitor/health/status.json` with owner-only permissions. It records no responses, launch arguments, user data or credentials.

## Update or remove

Repeat the install command to update the monitor and retain the cooldown state. To pause recovery for maintenance or stop using the monitor, remove only its agent, code and status file.

~~~sh
./scripts/portal-monitor-macos.sh uninstall
~~~

The web and tunnel agents continue under their original settings. Install the monitor again after maintenance if desired.

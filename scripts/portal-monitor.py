"""Short, independent launchd health check. No portal settings or credentials."""
import http.client
import json
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
HEALTH = ROOT / "health"
SOCKET = ROOT.parent / "state" / "portal.sock"
HOST = "luma.kaikoh.io"
LABEL = "io.kaikoh.luma.portal."
THRESHOLD = {"web": 3, "tunnel": 4}
COOLDOWN = 15 * 60
HEALTHY = {"ready", "public-ready"}
FAILURE = {"web": {"unresponsive"}, "tunnel": {"disconnected", "public-error"}}


def command(*args, timeout=6):
    """No shell, stderr, command logging, user configuration or proxy settings."""
    try:
        result = subprocess.run(args, capture_output=True, timeout=timeout,
                                env={"PATH": "/usr/bin:/bin:/usr/sbin:/sbin"})
        if result.returncode == 0:
            return result.stdout.decode("utf-8", "replace")
    except (OSError, subprocess.TimeoutExpired):
        pass
    return None


def target(kind):
    assert kind in THRESHOLD
    return "gui/{}/{}{}".format(os.getuid(), LABEL, kind)


def pid(kind):
    # Do not persist or print launchd's description, which includes arguments.
    info = command("/bin/launchctl", "print", target(kind)) or ""
    match = re.search(r"^\s*pid = ([1-9]\d*)\s*$", info, re.M)
    return int(match[1]) if match else 0


def head(*args):
    # Ignore curlrc and proxies. No cookies, redirects or response headers.
    return command("/usr/bin/curl", "-q", "--noproxy", "*", "--max-time", "5",
                   "-s", "-I", "-o", "/dev/null", "-w", "%{http_code}", *args)


def web_ok():
    return head("--unix-socket", str(SOCKET), "-H", "X-Forwarded-Proto: https",
                "http://" + HOST + "/") == "200"


def readiness(process):
    # Only inspect loopback TCP listeners owned by the specific launchd job.
    lines = command("/usr/sbin/lsof", "-nP", "-a", "-p", str(process),
                    "-iTCP", "-sTCP:LISTEN", "-Fn") or ""
    for line in lines.splitlines():
        match = re.fullmatch(r"n(127\.0\.0\.1|\[::1\]):(\d{1,5})", line)
        if not match or not 0 < int(match[2]) <= 65535:
            continue
        conn = http.client.HTTPConnection(match[1].strip("[]"), int(match[2]), timeout=2)
        try:
            conn.request("GET", "/ready")
            response = conn.getresponse()
            data = json.loads(response.read(2049))
            if not isinstance(data, dict) or data.get("status") != response.status:
                continue
            count = data.get("readyConnections")
            if type(count) is int:
                if response.status == 200 and count > 0:
                    return "ready"
                if response.status == 503 and count == 0:
                    return "disconnected"
        except (ValueError, OSError, http.client.HTTPException):
            pass
        finally:
            conn.close()
    # Missing metrics or an unrecognized response: no cookie or query string.
    status = head("https://" + HOST + "/")
    if status == "200":
        return "public-ready"
    if status in {"502", "503", "504", "521", "522", "523", "524", "530"}:
        return "public-error"
    return "unknown"


def online():
    # Independent verified TLS handshake only. No HTTP request or DNS lookup.
    try:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_default_certs()
        with socket.create_connection(("1.1.1.1", 443), timeout=4) as tcp:
            with context.wrap_socket(tcp, server_hostname="1.1.1.1"):
                return True
    except OSError:
        return False


def sample():
    web, tunnel = pid("web"), pid("tunnel")
    local = ("ready" if web_ok() else "unresponsive") if web else "waiting-launchd"
    edge = "waiting-launchd" if not tunnel else "waiting-web"
    if tunnel and local == "ready":
        edge = readiness(tunnel)
        if edge in FAILURE["tunnel"] and not online():
            edge = "connectivity-unconfirmed"
    return {"web": (web, local), "tunnel": (tunnel, edge)}


def decide(previous, readings, now):
    # Sleep, a changed process, a changed failure mode or a rapid manual reload
    # breaks the streak. Keep the outage latch and cooldown across relaunches.
    consecutive = 45 <= now - previous.get("checked", 0) <= 150
    state, action = {"checked": now}, None
    for kind, limit in THRESHOLD.items():
        process, health = readings[kind]
        old = previous.get(kind, {})
        same = consecutive and old.get("pid") == process
        failed = healthy = 0
        last = old.get("attempt", 0)
        locked = old.get("locked", False)
        outcome = old.get("outcome", "none")
        if health in HEALTHY:
            healthy = min(2, 1 + (old.get("healthy", 0) if same else 0))
            if healthy == 2:
                locked = False
        elif health in FAILURE[kind] and process:
            failed = min(limit, 1 + (old.get("failed", 0) if same and health == old.get("health") else 0))
            if failed == limit and not locked and (not last or now - last >= COOLDOWN):
                action = kind
                last, locked, outcome = now, True, "pending"
        state[kind] = dict(pid=process, health=health, failed=failed, healthy=healthy,
                           attempt=last, locked=locked, outcome=outcome)
    return state, action


def read_state():
    try:
        return json.loads((HEALTH / "status.json").read_bytes())
    except FileNotFoundError:
        return {}


def save(state):
    with tempfile.NamedTemporaryFile(mode="w", dir=HEALTH, delete=False) as stage:
        json.dump(state, stage, separators=(",", ":"))
        stage.flush()
        os.fsync(stage.fileno())
    os.replace(stage.name, HEALTH / "status.json")


def check():
    previous = read_state()
    readings = sample()
    now = int(time.time())
    state, action = decide(previous, readings, now)
    if action:
        # Never disturb a newly deployed/restarted service or a maintenance stop.
        current_pid = pid(action)
        if current_pid != readings[action][0] or web_ok() != (action == "tunnel"):
            readings[action] = (current_pid, "changed-during-check")
            save(decide(previous, readings, now)[0])
            return
    save(state)  # Persist the outage latch before asking launchd to intervene.
    if action:
        result = command("/bin/launchctl", "kickstart", "-k", target(action), timeout=15)
        state[action]["outcome"] = "requested" if result is not None else "failed"
        save(state)


def status():
    state = read_state()
    if not state:
        print("No sample yet.")
        return
    print("Last sample", time.strftime("%Y-%m-%d %H:%M:%S %Z", time.localtime(state["checked"])))
    for kind, limit in THRESHOLD.items():
        row = state[kind]
        print("{}  {}  failures {}/{}".format(kind, row["health"], row["failed"], limit))
        if row["attempt"]:
            print("  Last restart {}  {}  {}".format(row["outcome"],
                  time.strftime("%Y-%m-%d %H:%M:%S %Z", time.localtime(row["attempt"])),
                  "awaiting recovery" if row["locked"] else "recovered"))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if sys.argv[1:] == ["tick"]:
            check()
        elif sys.argv[1:] == ["status"]:
            status()
        else:
            sys.exit(2)
    except Exception:
        sys.exit("Health check unavailable. Verify monitor installation and local status.")

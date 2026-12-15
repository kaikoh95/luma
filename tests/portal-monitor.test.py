"""Isolated tests. All network, launchd and listener calls are mocked."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

scripts = Path(__file__).resolve().parents[1] / "scripts"
spec = importlib.util.spec_from_file_location("monitor", scripts / "portal-monitor.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Monitor(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.override(m, "HEALTH", Path(self.tmp.name))
        self.clock = self.override(m.time, "time", Mock(return_value=100000))
        self.process = {"web": 123, "tunnel": 456}
        self.launch = self.override(m, "pid", Mock(side_effect=self.process.get))
        self.web = self.override(m, "web_ok", Mock(return_value=True))
        self.ready = self.override(m, "readiness", Mock(return_value="ready"))
        self.online = self.override(m, "online", Mock(return_value=True))
        self.run = self.override(m, "command", Mock(return_value=""))
        self.override(m.socket, "create_connection", Mock(side_effect=AssertionError("network call")))
        self.override(m.subprocess, "run", Mock(side_effect=AssertionError("external command")))

    def override(self, obj, key, val):
        mock = patch.object(obj, key, val)
        self.addCleanup(mock.stop)
        return mock.start()

    def poll(self, count=1, step=60):
        for _ in range(count):
            self.clock.return_value += step
            m.check()
        return m.read_state()

    def test_web_only_limited_once_per_outage(self):
        self.web.return_value = False
        self.poll(2)
        self.run.assert_not_called()
        report = self.poll()
        self.run.assert_called_once_with("/bin/launchctl", "kickstart", "-k", m.target("web"), timeout=15)
        self.ready.assert_not_called()
        self.assertTrue(report["web"]["locked"])
        self.assertEqual(report["tunnel"]["health"], "waiting-web")
        self.process["web"] = 999
        self.poll(40)
        self.assertEqual(self.run.call_count, 1)
        self.assertEqual((m.HEALTH / "status.json").stat().st_mode & 0o777, 0o600)

    def test_tunnel_requires_contiguous_failure_while_connected(self):
        self.ready.return_value = "disconnected"
        self.online.return_value = False
        self.assertEqual(self.poll(12)["tunnel"]["failed"], 0)
        self.online.return_value = True
        self.poll(3)
        self.ready.return_value = "unknown"
        self.poll()
        self.ready.return_value = "public-error"
        self.poll(3)
        self.run.assert_not_called()
        self.poll()
        self.run.assert_called_once_with("/bin/launchctl", "kickstart", "-k", m.target("tunnel"), timeout=15)
        self.poll(40)
        self.assertEqual(self.run.call_count, 1)

    def test_sleep_pid_changes_and_unloaded_jobs_break_the_streak(self):
        self.web.return_value = False
        self.poll(2)
        self.poll(step=1800)
        self.poll()
        self.process["web"] = 765
        self.poll(2)
        self.poll(8, step=2)
        self.process["web"] = 0
        self.assertEqual(self.poll(10)["web"]["health"], "waiting-launchd")
        self.run.assert_not_called()

    def test_healthy_samples_and_cooldown_both_required(self):
        self.ready.return_value = "disconnected"
        self.poll(4)
        self.ready.return_value = "ready"
        self.poll()
        self.ready.return_value = "disconnected"
        self.poll(20)
        self.assertEqual(self.run.call_count, 1)
        self.ready.return_value = "public-ready"
        self.poll(2)
        self.ready.return_value = "disconnected"
        self.poll(4)
        self.assertEqual(self.run.call_count, 2)
        self.ready.return_value = "ready"
        self.poll(2)
        self.ready.return_value = "disconnected"
        self.poll(12)
        self.assertEqual(self.run.call_count, 2)
        self.poll()
        self.assertEqual(self.run.call_count, 3)

    def test_recheck_before_restart_and_failure_latch(self):
        self.web.return_value = False
        self.poll(2)
        self.web.side_effect = [False, True]
        self.assertEqual(self.poll()["web"]["failed"], 0)
        self.run.assert_not_called()
        self.web.side_effect = None
        self.poll(2)
        self.launch.side_effect = [123, 456, 789]
        self.assertEqual(self.poll()["web"]["failed"], 0)
        self.run.assert_not_called()
        self.launch.side_effect = self.process.get

        def failed(*args, **kwargs):
            self.assertEqual(m.read_state()["web"]["outcome"], "pending")
            return None
        self.run.side_effect = failed
        self.assertEqual(self.poll(30)["web"]["outcome"], "failed")
        self.assertEqual(self.run.call_count, 1)

    def test_healthy_or_absent_services_never_probe_the_internet(self):
        self.poll(3)
        self.process["tunnel"] = 0
        self.poll(7)
        self.online.assert_not_called()
        self.run.assert_not_called()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            m.status()
        self.assertIn("tunnel  waiting-launchd", out.getvalue())
        self.assertNotIn(str(m.SOCKET), out.getvalue())


class Probes(unittest.TestCase):
    @patch.object(m, "command")
    @patch.object(m.http.client, "HTTPConnection")
    def test_listener_matches_only_launchd_pid_and_loopback(self, connect, run):
        run.return_value = 'p432\nn*:20242\nn10.0.0.2:123\nn127.0.0.1:20333\n'
        response = connect.return_value.getresponse.return_value
        for status, count, expected in [(200, 2, "ready"), (503, 0, "disconnected")]:
            response.status = status
            response.read.return_value = json.dumps(dict(status=status, readyConnections=count, connectorId="private"))
            self.assertEqual(m.readiness(432), expected)
            connect.assert_called_with("127.0.0.1", 20333, timeout=2)
            connect.return_value.request.assert_called_with("GET", "/ready")
            run.assert_called_with("/usr/sbin/lsof", "-nP", "-a", "-p", "432", "-iTCP", "-sTCP:LISTEN", "-Fn")
        self.assertEqual(run.call_count, 2)

    @patch.object(m, "command")
    def test_public_fallback_is_only_an_anonymous_head_on_missing_metrics(self, run):
        for status, health in [("200", "public-ready"), ("530", "public-error"), ("403", "unknown"),
                               ("302", "unknown"), (None, "unknown")]:
            run.side_effect = [None, status]
            self.assertEqual(m.readiness(321), health)
            args = run.call_args.args
            self.assertEqual(args[:4], ("/usr/bin/curl", "-q", "--noproxy", "*"))
            self.assertIn("-I", args)
            self.assertEqual(args[-1], "https://luma.kaikoh.io/")
            self.assertFalse(any(arg in args for arg in ("-L", "-b", "-H", "-u")))

    @patch.object(m, "command")
    def test_private_probe_never_uses_a_public_route(self, run):
        run.return_value = "200"
        self.assertTrue(m.web_ok())
        self.assertIn("--unix-socket", run.call_args.args)
        self.assertIn(str(m.SOCKET), run.call_args.args)
        run.return_value = "    pid = 5432\n    arguments = {...}\n"
        self.assertEqual(m.pid("tunnel"), 5432)
        run.assert_called_with("/bin/launchctl", "print", m.target("tunnel"))

    @patch.object(m.socket, "create_connection")
    @patch.object(m.ssl, "SSLContext")
    def test_connectivity_probe_only_performs_tls_handshake(self, context, dial):
        self.assertTrue(m.online())
        dial.assert_called_once_with(("1.1.1.1", 443), timeout=4)
        context.assert_called_once_with(m.ssl.PROTOCOL_TLS_CLIENT)
        context.return_value.load_default_certs.assert_called_once_with()
        sock = context.return_value.wrap_socket.return_value.__enter__.return_value
        sock.send.assert_not_called()
        sock.sendall.assert_not_called()
        dial.side_effect = OSError()
        self.assertFalse(m.online())


class Installer(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "darwin", "requires the macOS sandbox")
    def test_sandbox_access_is_limited_to_own_files_and_socket(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as root:
            home = Path(root).resolve() / "home"
            portal = home / "Library/Application Support/LumaPortal"
            monitor = portal / "monitor"
            (monitor / "health").mkdir(parents=True)
            (portal / "state").mkdir()
            for path in [portal / "state/private-test", portal / "test.txt"]:
                path.touch()
            for file in ["portal-monitor.py", "portal-monitor.sb"]:
                shutil.copy(scripts / file, monitor / file)
            guard = ["/usr/bin/sandbox-exec", "-D", "HOME_DIR="+str(home), "-D", "MONITOR_DIR="+str(monitor),
                     "-D", "SOCKET="+str(portal / "state/portal.sock"), "-f", str(monitor / "portal-monitor.sb"),
                     "/usr/bin/python3", "-I", "-B", "-S"]
            subprocess.run(guard+["-", str(monitor)], cwd="/", text=True, check=True, input="""
import sys, pathlib, runpy
monitor = pathlib.Path(sys.argv[1])
for path in [monitor.parent / 'state/private-test', monitor.parent / 'test.txt']:
    try:
        path.read_bytes()
    except PermissionError:
        continue
    raise SystemExit('guard did not block fixture')
mod = runpy.run_path(str(monitor / 'portal-monitor.py'))
mod['save']({'mock': 1})
assert mod['read_state']() == {'mock': 1}
""")

    def test_only_monitor_job_is_scheduled(self):
        script = (scripts / "portal-monitor-macos.sh").read_text()
        python = script.split("<<'PY'\n")[1].split("\nPY\n")[0]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.plist"
            label = "io.kaikoh.luma.portal.monitor"
            subprocess.run([sys.executable, "-I", "-B", "-S", "-", str(path), label, tmp,
                            "/usr/bin/sandbox-exec"], input=python, text=True, check=True)
            spec = plistlib.loads(path.read_bytes())
            self.assertTrue(spec["RunAtLoad"])
            self.assertEqual(spec["StartInterval"], 60)
            self.assertNotIn("KeepAlive", spec)
            self.assertEqual(spec["Label"], label)
            self.assertEqual(spec["ProgramArguments"][-1], "tick")
            self.assertEqual(spec["StandardErrorPath"], "/dev/null")
            self.assertNotIn("tunnel.json", str(spec))


if __name__ == "__main__":
    unittest.main()

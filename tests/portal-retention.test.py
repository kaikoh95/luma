"""Exercise the macOS portal installer in a disposable home without services or networking."""
import fcntl
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts/portal-macos.sh"

# Only the utilities on the explicit allowlist below are real, and env starts
# nothing but a node stand-in. No stub executes its arguments, including the
# JavaScript supplied on standard input.
STUB = r"""#!/bin/bash
set -eu
case "${0##*/}" in
    id) echo 501 ;;
    npm)
        test "$1" = ci
        if [[ "$*" == *"--omit=dev"* ]]; then
            [[ "$*" == *"--omit=optional"* && "$*" == *"--ignore-scripts"* ]]
            mkdir -p node_modules/pdfjs-dist/build
            echo license > node_modules/pdfjs-dist/LICENSE
            echo core > node_modules/pdfjs-dist/build/pdf.min.mjs
            echo worker > node_modules/pdfjs-dist/build/pdf.worker.min.mjs
            echo unused > node_modules/pdfjs-dist/build/unused.mjs
        fi ;;
    cloudflared) test "$1" = tunnel && test "$5" = validate ;;
    sandbox-exec)
        test "$LUMA_PORTAL_DATA" = "$BASE/build.pending/preflight"
        test -d "$LUMA_PORTAL_DATA"
        [[ "$*" == *"STATE_DIR=$LUMA_PORTAL_DATA"* ]]
        echo preflight >>"$EVENTS"
        test "$FAIL" != preflight ;;
    node)
        # The installer probes Node.js in an empty environment, so only this
        # file's own path says where to record what the probe asked for.
        if [[ "$1" == --permission ]]; then printf '%s\n' "$@" >"${0%/*}/../probe"
        elif [[ "$1" == build-auth.js ]]; then mkdir public; echo bundled > public/auth-client.js
        else test "$1" = -e; read -r line; test "$line" = ready; fi ;;
    sleep|plutil) exit 0 ;;
    cp)
        if [[ "$FAIL" == restore && "$1" == "$BASE/build.pending/old/cloudflared.yml" ]]; then
            echo restore-error >>"$EVENTS"
            exit 1
        fi
        exec /bin/cp "$@" ;;
    launchctl|curl)
        app="$BASE/app/site/server.js"
        old="$BASE/build.pending/old/app/site/server.js"
        now=none; prior=none
        if [[ -f "$app" ]]; then now=$(<"$app"); fi
        if [[ -f "$old" ]]; then prior=$(<"$old"); fi
        if [[ "${0##*/}" == curl ]]; then
            echo "health $now $prior" >>"$EVENTS"
            [[ "$now" != bad || ( "$FAIL" != startup && "$FAIL" != restore ) ]] || exit 1
            echo ready
        else
            echo "$1 $now $prior" >>"$EVENTS"
            if [[ "$1" == print ]]; then echo 'state = running'; fi
        fi ;;
    *) exit 90 ;;
esac
"""

# What the official Node.js 24.18.0 answers to the web process's options. The
# installer must ask it nothing else, so any other call exits with a code
# that the installer never uses.
OLD_NODE = r"""#!/bin/bash
for option in "$@"; do
    if [[ "$option" == --allow-net ]]; then echo "$0: bad option: --allow-net" >&2; exit 9; fi
done
exit 90
"""


def snapshot(root):
    return {p.relative_to(root): p.read_bytes() if p.is_file() else None for p in root.rglob("*")}


@unittest.skipUnless(sys.platform == "darwin", "macOS lockf and cp semantics")
class PortalRetention(unittest.TestCase):
    def setUp(self):
        # A short path also exercises the installer's Unix socket length check.
        temp = tempfile.TemporaryDirectory(prefix="portal-", dir="/tmp")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.home = self.root / "home"
        self.base = self.home / "Library/Application Support/LumaPortal"
        self.stage = self.base / "build.pending"
        self.events = self.root / "events"
        tools = self.tools = self.root / "tools"
        tools.mkdir()
        for name in "dirname mkdir cmp cat grep lockf rm mv env".split():
            (tools / name).symlink_to(shutil.which(name, path="/usr/bin:/bin"))
        (tools / "python3").symlink_to(sys.executable)
        # One file under every stand-in's name. macOS checks each new program
        # on its first run, which takes over a tenth of a second per file.
        stub = self.root / "stub"
        stub.write_text(STUB)
        stub.chmod(0o700)
        for name in "id npm node cloudflared sandbox-exec plutil sleep launchctl cp curl".split():
            (tools / name).symlink_to(stub)
        self.env = dict(HOME=str(self.home), TMPDIR=temp.name, PATH=str(tools),
                        BASE=str(self.base), EVENTS=str(self.events), PYTHONNOUSERSITE="1")
        # The fixture is the checkout's own source, so it holds whatever the
        # installer copies today. A list of file names kept here went stale.
        # Installed packages, private settings and hidden files stay behind.
        for name in ("hub", "scripts", "site", "web"):
            shutil.copytree(REPO / name, self.root / name, symlinks=True,
                            ignore=shutil.ignore_patterns("node_modules", "supabase.json", ".*"))
        self.script = self.root / "scripts/portal-macos.sh"
        source = SCRIPT.read_text().replace("/usr/bin/sandbox-exec", str(tools / "sandbox-exec"))
        self.assertNotRegex(source, r"/(?:s?bin)/(?:launchctl|curl|npm|node|cloudflared|sandbox-exec)\b")
        # The stand-ins are found through PATH alone. The installer may put
        # its Node's directory in front and change nothing else.
        self.assertEqual(re.findall(r"\bPATH=.*", source), ['PATH="$(dirname "$node"):$PATH"'])
        self.script.write_text(source)
        for name in ("state", "previous-20250101-010101-old", "build.personal", "unrelated"):
            directory = self.base / name
            directory.mkdir(parents=True)
            (directory / "keep").write_text("preserved")
        (self.base / "tunnel.json").write_text('{"TunnelID":"00000000-0000-4000-8000-000000000000"}')
        (self.base / "state/google-client-id").write_text("fixture")
        self.deploy("first")
        self.before = snapshot(self.home)

    def install(self, fail="", **env):
        self.events.write_text("")
        return subprocess.run(["/bin/bash", self.script], cwd=self.root, env=dict(self.env, FAIL=fail, **env),
                              text=True, capture_output=True, timeout=15)

    def deploy(self, version, fail="", ok=True):
        (self.root / "site/server.js").write_text(version)
        (self.root / "scripts/portal-tunnel.sb").write_text(version)
        result = self.install(fail)
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)
        return self.events.read_text().splitlines()

    def old_node(self, path):
        path.parent.mkdir(exist_ok=True)
        # The name may be a link to the file all stand-ins share.
        path.unlink(missing_ok=True)
        path.write_text(OLD_NODE)
        path.chmod(0o700)
        return str(path)

    def assert_stops_for_node(self, home=None, **env):
        """One plain line names the Node.js to install. The home and the services are left alone."""
        home = home or self.home
        before = snapshot(home)
        result = self.install(**env)
        self.assertEqual((result.returncode, result.stdout), (1, ""), result.stdout + result.stderr)
        self.assertEqual(len(result.stderr.splitlines()), 1, result.stderr)
        self.assertIn("Node.js 26", result.stderr)
        self.assertEqual(self.events.read_text(), "")
        self.assertEqual(snapshot(home), before)

    def test_node_that_rejects_the_launch_command_leaves_the_install_untouched(self):
        self.old_node(self.tools / "node")
        self.assert_stops_for_node()

    def test_node_that_rejects_the_launch_command_changes_nothing_in_a_new_home(self):
        home = self.root / "new"
        base = home / "Library/Application Support/LumaPortal"
        base.mkdir(parents=True)
        (base / "tunnel.json").write_text('{"TunnelID":"00000000-0000-4000-8000-000000000000"}')
        (base / "google-client-id").write_text("fixture")
        self.old_node(self.tools / "node")
        self.assert_stops_for_node(home, HOME=str(home), BASE=str(base))
        # No state, no lock file, no staging directory and no LaunchAgents.
        self.assertEqual({p.name for p in base.iterdir()}, {"tunnel.json", "google-client-id"})
        self.assertEqual([p.name for p in (home / "Library").iterdir()], ["Application Support"])

    def test_missing_node_names_the_version_to_install(self):
        (self.tools / "node").unlink()
        self.assert_stops_for_node()

    def test_probe_checks_the_node_that_would_be_installed(self):
        # A working node is on PATH. The installer would copy the other one.
        (self.root / "probe").unlink(missing_ok=True)
        self.assert_stops_for_node(LUMA_NODE=self.old_node(self.root / "old/node"))
        self.assertFalse((self.root / "probe").exists())

    def test_web_agent_runs_node_with_exactly_the_probed_options(self):
        # These options are the web process's second protection layer. A
        # change to them has to change this test.
        app, state = self.base / "app", self.base / "state"
        options = ["--permission", "--allow-net", f"--allow-fs-read={app}/site", f"--allow-fs-read={app}/hub",
                   f"--allow-fs-read={app}/web", f"--allow-fs-read={state}", f"--allow-fs-write={state}"]
        with (self.home / "Library/LaunchAgents/io.kaikoh.luma.portal.web.plist").open("rb") as file:
            command = plistlib.load(file)["ProgramArguments"]
        # setUp put the stand-in's path where the installer names the sandbox program.
        self.assertEqual(command, [str(self.tools / "sandbox-exec"), "-D", f"HOME_DIR={self.home}",
                                   "-D", f"APP_DIR={app}", "-D", f"STATE_DIR={state}", "-f", f"{app}/portal-web.sb",
                                   f"{app}/node", *options, f"{app}/site/server.js"])
        probe = self.root / "probe"
        self.assertTrue(probe.is_file(), "The installer did not probe Node.js")
        self.assertEqual(probe.read_text().splitlines(), [*options, "-e", "0"])

    def test_upgrades_retain_prior_app_through_checks_only(self):
        (self.base / "supabase.json").write_text("{}")
        for old, new in (("first", "second"), ("second", "third")):
            events = self.deploy(new)
            self.assertIn(f"health {new} {old}", events)
            self.assertIn(f"print {new} {old}", events)
            self.assertEqual((self.base / "app/site/server.js").read_text(), new)
            self.assertEqual((self.base / "app/site/public/auth-client.js").read_text(), "bundled\n")
            pdf = self.base / "app/site/node_modules/pdfjs-dist"
            self.assertEqual({str(p.relative_to(pdf)) for p in pdf.rglob("*") if p.is_file()},
                             {"LICENSE", "build/pdf.min.mjs", "build/pdf.worker.min.mjs"})
            self.assertEqual({p.name for p in self.base.iterdir() if p.is_dir()},
                             {"app", "state", "previous-20250101-010101-old", "build.personal", "unrelated"})
            for path in self.base.glob("*/keep"):
                self.assertEqual(path.read_text(), "preserved")
            self.assertEqual(len(list(self.base.glob("*/keep"))), 4)

    def test_preflight_failure_leaves_previous_install_untouched(self):
        self.assertEqual(self.deploy("bad", "preflight", ok=False), ["preflight"])
        self.assertEqual(snapshot(self.home), self.before)

    def test_failed_start_restores_app_configs_and_services(self):
        events = self.deploy("bad", "startup", ok=False)
        self.assertIn("health bad first", events)
        self.assertIn("bootstrap first none", events)
        self.assertEqual(snapshot(self.home), self.before)

    def test_failed_config_restore_preserves_recovery_stage(self):
        config = self.base / "cloudflared.yml"
        config.write_text("original config")
        self.assertIn("restore-error", self.deploy("bad", "restore", ok=False))
        self.assertEqual((self.stage / "old/cloudflared.yml").read_text(), "original config")
        self.assertEqual((self.base / "app/site/server.js").read_text(), "first")
        before_retry = snapshot(self.home)
        self.assertEqual(self.deploy("retry", ok=False), [])
        self.assertEqual(snapshot(self.home), before_retry)

    def test_concurrent_install_refuses_busy_lock(self):
        with (self.base / ".deploy.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(self.deploy("racing", ok=False), [])
            self.assertEqual(snapshot(self.home), self.before)
        self.deploy("unlocked")


if __name__ == "__main__":
    unittest.main()

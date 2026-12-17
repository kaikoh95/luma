"""Exercise the macOS portal installer in a disposable home without services or networking."""
import fcntl
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/portal-macos.sh"

# Only the file utilities on the explicit allowlist below are real. No stub
# executes its arguments, including the JavaScript supplied on standard input.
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
        if [[ "$1" == build-auth.js ]]; then mkdir public; echo bundled > public/auth-client.js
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
        tools = self.root / "tools"
        tools.mkdir()
        for name in "dirname mkdir cmp cat grep lockf rm mv".split():
            (tools / name).symlink_to(shutil.which(name, path="/usr/bin:/bin"))
        (tools / "python3").symlink_to(sys.executable)
        for name in "id npm node cloudflared sandbox-exec plutil sleep launchctl cp curl".split():
            (tools / name).write_text(STUB)
            (tools / name).chmod(0o700)
        self.env = dict(HOME=str(self.home), TMPDIR=temp.name, PATH=str(tools),
                        BASE=str(self.base), EVENTS=str(self.events), PYTHONNOUSERSITE="1")
        self.script = self.root / "scripts/portal-macos.sh"
        self.script.parent.mkdir()
        source = SCRIPT.read_text().replace("/usr/bin/sandbox-exec", str(tools / "sandbox-exec"))
        self.assertNotRegex(source, r"/(?:s?bin)/(?:launchctl|curl|npm|node|cloudflared|sandbox-exec)\b")
        self.script.write_text(source)
        for name in ("scripts/portal-web.sb", "site/public/index.html", "site/lib/auth.js",
                     "site/client/auth.js", "site/build-auth.js", "site/package.json", "site/package-lock.json",
                     "web/install-page.js", "web/install-page.css", "web/install-public.html", "web/builds.js", "web/release.js",
                     "web/constellation.js", "web/constellation.css",
                     "web/workflow-plan.js", "web/workflow-canvas.js", "web/workflow-canvas.css",
                     "web/account-methods.js", "web/phone-preview.js", "web/chat-remotes.js", "web/browser-review.js", "web/browser-review.css", "web/browser-surface.js", "web/browser-surface.css", "web/conductor.js", "web/conductor.css", "web/voice-session.js",
                     "web/theme.css", "web/theme.js", "web/host-move.js", "web/host-move.css", "web/host-plan.js", "web/workflows.js", "web/diagram.js", "web/diagram-export.js", "web/workflows.css", "web/sidebar.js", "web/icons.js", "web/lucide-LICENSE.txt", "web/workspace-home.css", "web/chat-history.js", "web/desktop-button.js", "web/chat-rich.js", "web/chat-rich.css", "web/work-preview.js", "web/work-preview.css", "web/tmux-card.js", "web/assist.js", "web/session-view.js", "web/session-view.css", "web/run-stream.js", "web/usage-chart.js", "web/usage-chart.css", "web/usage-search.js", "web/agent-files.js", "web/note-editor.js", "web/note-editor.css",
                     "web/note-source.js", "web/note-source.css", "web/note-passages.js", "web/note-previews.js",
                     "web/note-recorder.js", "web/note-recorder.css",
                     "web/agent-routing.js", "web/agent-routing.css", "web/note-rich.js", "web/note-attachments.js", "web/note-lines.js", "web/note-library.js", "web/note-library.css", "web/schedule-time.js", "web/usage-report.js", "web/table-preview.js", "web/table-data.js", "web/table-preview.css"):
            path = self.root / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text("fixture")
        for name in ("state", "previous-20250101-010101-old", "build.personal", "unrelated"):
            directory = self.base / name
            directory.mkdir(parents=True)
            (directory / "keep").write_text("preserved")
        (self.base / "tunnel.json").write_text('{"TunnelID":"00000000-0000-4000-8000-000000000000"}')
        (self.base / "state/google-client-id").write_text("fixture")
        self.deploy("first")
        self.before = snapshot(self.home)

    def deploy(self, version, fail="", ok=True):
        (self.root / "site/server.js").write_text(version)
        (self.root / "scripts/portal-tunnel.sb").write_text(version)
        self.events.write_text("")
        result = subprocess.run(["/bin/bash", self.script], cwd=self.root, env=dict(self.env, FAIL=fail),
                                text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)
        return self.events.read_text().splitlines()

    def test_upgrades_retain_prior_app_through_checks_only(self):
        (self.base / "supabase.json").write_text("{}")
        for old, new in (("first", "second"), ("second", "third")):
            events = self.deploy(new)
            self.assertIn(f"health {new} {old}", events)
            self.assertIn(f"print {new} {old}", events)
            self.assertEqual((self.base / "app/site/server.js").read_text(), new)
            self.assertTrue((self.base / "app/site/public/auth-client.js").is_file())
            for asset in ("account-methods.js", "phone-preview.js", "chat-remotes.js", "constellation.js", "constellation.css", "diagram-export.js", "workflow-plan.js", "workflow-canvas.js", "workflow-canvas.css"):
                self.assertTrue((self.base / "app/site/public" / asset).is_file(), asset)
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

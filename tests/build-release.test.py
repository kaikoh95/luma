"""Offline release tests using only disposable directories and synthetic payloads."""
from contextlib import contextmanager
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.dont_write_bytecode = True
script = Path(__file__).resolve().parents[1] / "scripts/build-release.py"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = load("build_release", script)
installer = load("verify_installers", script.with_name("verify-installers.py"))
coordinator = load("package_coordinator", script.with_name("package-coordinator.py"))


def fixture(folder, payload):
    folder.mkdir()
    for name in release.CORE | release.EXTRA:
        (folder / name).write_bytes(payload + name.encode("ascii"))
    release.write_manifest(folder, "SHA256SUMS")
    extra = "".join(f"{release.digest(folder / n)}  {n}\n" for n in sorted(release.EXTRA))
    (folder / "Luma-Extras-SHA256SUMS").write_text(extra)
    return release.checksums(folder)


@contextmanager
def checkout():
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        with patch.object(release, "ROOT", root):
            yield root


class ReleaseTests(unittest.TestCase):
    def test_private_files_in_git_block_release_even_outside_build_inputs(self):
        for name in ("Usage.md", "log/USAGE.md.part", "other-costs.md", "scripts/usage.py",
                     ".env.local", "setup/signing.key", "mac/credentials.json"):
            with self.subTest(name=name), patch.object(release, "git", return_value=name.encode()):
                with self.assertRaisesRegex(ValueError, "private files"):
                    release.snapshot(None, "HEAD")

    def test_draft_requires_new_aligned_desktop_version(self):
        import json
        version = json.loads((release.ROOT / "package.json").read_text())["version"]
        current = {"tag_name": "v" + version, "draft": False, "prerelease": False}
        fork = "example/fork"
        self.assertEqual(release.draft_base([], fork), "")
        with self.assertRaisesRegex(ValueError, "Missing prior"):
            release.draft_base([], "kaikoh95/luma")
        for item in (current, dict(current, draft=True), dict(current, tag_name="v999.0.0")):
            self.assertIsNone(release.draft_base([item], fork))
        previous = dict(current, tag_name="v0.0.1")
        self.assertEqual(release.draft_base([previous], fork), "v0.0.1")
        with self.assertRaisesRegex(ValueError, "pending draft"):
            release.draft_base([previous, dict(current, draft=True, tag_name="v0.0.2")], fork)
        with patch.object(Path, "read_bytes", return_value=b"fake"), patch("plistlib.loads", return_value={"CFBundleShortVersionString":"0.0.0"}):
            with self.assertRaisesRegex(ValueError, "Align package"):
                release.draft_base([previous], fork)

    def test_mac_signing_inputs(self):
        import plistlib
        for path in ("mac/Transcribe.swift", "mac/Launcher/Info.plist", "mac/Launcher/Luma.entitlements", "mac/signing.py"):
            self.assertIn(path, release.SOURCES)
        entitlements = plistlib.loads((script.parent.parent / "mac/Launcher/Luma.entitlements").read_bytes())
        self.assertEqual(entitlements, {"com.apple.security.device.audio-input": True})

    def test_developer_id_and_keychain_profile_require_explicit_pair(self):
        team, profile = "ABC123DEFG", "Luma notary"
        self.assertIsNone(release.distribution(None, None))
        for values in [(team, None), (None, profile), ("", ""), ("abc123defg", profile),
                       ("ABC123DEF", profile), (team, "-v"), (team, "bad\nname"), (team, "/tmp/key")]:
            with self.subTest(values=values), self.assertRaises(ValueError):
                release.distribution(*values)
        flags = ["--developer-id", team, "--notary-profile", profile]
        with patch.object(release, "refresh") as refresh, patch.object(release, "verify") as verify:
            with patch.object(sys, "argv", ["build-release", "--verify-only", *flags]), self.assertRaises(ValueError):
                release.main()
            refresh.assert_not_called()
            verify.assert_not_called()
            with patch.object(sys, "argv", ["build-release", "--check-only", *flags]), \
                    patch.object(sys, "platform", "darwin"), patch.object(release.platform, "machine", return_value="arm64"):
                release.main()
            refresh.assert_called_once_with(True, release.Distribution(team, profile), initial=False)

    def test_signed_release_cannot_be_replaced_by_ad_hoc_build(self):
        with checkout() as root:
            (root / "releases").mkdir()
            (root / "temp").mkdir()
            with zipfile.ZipFile(root / "releases" / release.MAC, "w") as archive:
                archive.writestr("Luma.app/Contents/MacOS/Luma", b"synthetic launcher")
            for requirement in (b'designated => identifier "local.luma.mac" and anchor apple generic', b""):
                with patch.object(release, "command", return_value=requirement), patch.object(release, "snapshot") as build:
                    with self.assertRaisesRegex(ValueError, "prior release"):
                        release.build(root, "main")
                    build.assert_not_called()
                (root / "temp" / "previous-Luma").unlink()
            ad_hoc = b'# designated => cdhash H"' + b'1' * 40 + b'"\n'
            with patch.object(release, "command", return_value=ad_hoc):
                self.assertIsNone(release.previous_app(root, None))

    @patch("builtins.print")
    def test_notarytool_requires_acceptance_before_any_stapling(self, _output):
        for reply in (b'{"status":"Invalid"}', b'{"status":"In Progress"}', b"{}", b"null", b"malformed"):
            with self.subTest(reply=reply), patch.object(release, "command", return_value=reply) as run:
                with self.assertRaises(ValueError):
                    release.notarize(Path(release.MAC), Path("Luma.app"), "fixture")
                self.assertEqual(run.call_count, 1)
                self.assertEqual(run.call_args.args[0][1:3], ["notarytool", "submit"])

    @patch("builtins.print")
    def test_mac_release_pipeline_preserves_tickets_in_both_downloads_and_final_checksums(self, _output):
        for signing in (None, release.Distribution("ABC123DEFG", "fixture-notary")):
            with self.subTest(signing=signing), checkout() as root:
                source = root / "source"
                app = source / "mac/bin/Luma.app"
                previous = root / "temp/previous/Luma.app" if signing else None
                (root / "temp").mkdir()
                (app / "Contents/MacOS").mkdir(parents=True)
                (app / "Contents/MacOS/Luma").write_bytes(b"launcher")
                (app / "Contents/Info.plist").write_bytes(b"info")
                (source / "LICENSE").write_bytes(b"notice")
                for name in ("Luma-LICENSE.txt", "hub/server.js", "web/index.html", "node", "package.json", "Node-LICENSE.txt"):
                    path = app / "Contents/Resources" / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b"notice")
                portable = source / "tmp/pool-builds"
                portable.mkdir(parents=True)
                for name in release.PORTABLE:
                    (portable / name).write_bytes(name.encode())
                image = root / "release" / release.DMG
                archive = root / "release" / release.MAC
                ticket = "Contents/CodeResources"
                builds, submissions, checks, validations = [], [], [], []

                def run(argv, cwd, **kwargs):
                    if argv[1:3] != ["notarytool", "submit"]:
                        self.assertNotIn("fixture-notary", argv)
                    if argv[1] == "mac/build.sh":
                        builds.append(argv[2:])
                    elif argv[1:3] == ["mac/signing.py", "identity"]:
                        return b"A" * 40 + b"\n"
                    elif argv[1:3] == ["mac/signing.py", "verify"]:
                        self.assertEqual(argv[4:], ["--developer-id", signing.team, "--previous", previous])
                        checks.append(argv[3])
                    elif argv[0] == "/usr/bin/zip":
                        with zipfile.ZipFile(archive, "x") as bundle:
                            for path in app.rglob("*"):
                                if path.is_file():
                                    bundle.write(path, path.relative_to(app.parent))
                    elif argv[0] == "/usr/bin/ditto":
                        with zipfile.ZipFile(archive) as bundle:
                            bundle.extractall(argv[-1])
                    elif argv[1:3] == ["notarytool", "submit"]:
                        self.assertIn("--wait", argv)
                        self.assertEqual(argv[argv.index("--keychain-profile") + 1], signing.profile)
                        submissions.append(argv[3])
                        if argv[3] == archive:
                            self.assertFalse((app / ticket).exists())
                        else:
                            self.assertEqual(image.read_bytes(), b"disk signed")
                        return b'{"status":"Accepted"}'
                    elif argv[1:3] == ["stapler", "staple"]:
                        if argv[3] == app:
                            (app / ticket).write_bytes(b"ticket")
                        else:
                            image.write_bytes(image.read_bytes() + b" ticket")
                    elif argv[1:3] == ["stapler", "validate"]:
                        validations.append(argv[3])
                        if argv[3] != image:
                            self.assertEqual((argv[3] / ticket).read_bytes(), b"ticket")
                    elif "scripts/package-downloads.py" in argv:
                        with zipfile.ZipFile(archive) as bundle:
                            self.assertEqual("Luma.app/" + ticket in bundle.namelist(), bool(signing))
                        extras = argv[-1]
                        extras.mkdir()
                        (extras / release.DMG).write_bytes(b"disk")
                        (extras / "Luma-App-Icons.zip").write_bytes(b"icons")
                        release.write_manifest(extras, "Luma-Extras-SHA256SUMS")
                    elif argv[:2] == ["/usr/bin/codesign", "--sign"]:
                        self.assertEqual(argv[2], "A" * 40)
                        self.assertIn("--timestamp", argv)
                        image.write_bytes(b"disk signed")
                    elif argv[:2] == ["/usr/bin/codesign", "--verify"]:
                        self.assertEqual(argv[-1], image)
                        self.assertIn("A" * 40, argv[-2])
                    elif argv[1] != "scripts/verify-installers.py":
                        self.fail(f"Unexpected command {argv}")

                with patch.object(release, "previous_app", return_value=previous), \
                        patch.object(release, "snapshot", return_value=(source, ())), \
                        patch.object(release, "command", run), patch.object(release, "package_coordinator"), \
                        patch.object(release, "verify", side_effect=lambda stage, *_: release.checksums(stage)):
                    stage, hashes = release.build(root, "main", signing)
                self.assertEqual(hashes, release.checksums(stage))
                self.assertEqual(submissions, [archive, image] if signing else [])
                self.assertEqual(image.read_bytes(), b"disk signed ticket" if signing else b"disk")
                self.assertEqual(builds, [["--bundle", "--developer-id", signing.team]] if signing else [["--bundle"]])
                self.assertEqual(checks, [app, root / "temp/stapled/Luma.app"] if signing else [])
                self.assertEqual(validations, [*checks, image] if signing else [])

    def test_only_desktop_assets_in_both_release_and_installer_verification(self):
        expected = {"SHA256SUMS": {"Luma-macOS-arm64.zip", "Luma-Windows-x64.zip",
                                   "Luma-Linux-arm64.tar.gz", "Luma-Linux-x64.tar.gz"},
                    "Luma-Extras-SHA256SUMS": {"Luma-macOS-arm64.dmg", "Luma-App-Icons.zip"}}
        self.assertEqual(release.MANIFESTS, expected)
        self.assertEqual(installer.CHECKS, expected)
        with checkout() as root:
            folder = root / "releases"
            fixture(folder, b"desktop")
            self.assertEqual(len(list(folder.iterdir())), 8)
            installer.verify_hashes(folder)
            for manifest in expected:
                path = folder / manifest
                saved = path.read_text()
                path.write_text(saved + saved.splitlines(keepends=True)[0])
                for verify in (release.checksums, installer.verify_hashes):
                    with self.assertRaises(ValueError):
                        verify(folder)
                path.write_text(saved)
            (folder / "unexpected.txt").write_bytes(b"keep")
            for verify in (release.checksums, installer.verify_hashes):
                with self.assertRaises(ValueError):
                    verify(folder)

    def test_snapshot_copies_only_release_sources(self):
        with checkout() as root:
            inputs = {"scratch/review.sh", "spare/Extra.swift", "other/src/Extra.js",
                      "hub/server.js", "web/app.js", "mac/Launcher/App.swift"}
            with patch.object(release, "git", return_value="\0".join(inputs).encode()), \
                    patch.object(release, "command", side_effect=InterruptedError) as archive:
                with self.assertRaises(InterruptedError):
                    release.snapshot(root, "commit")
            files = archive.call_args.args[0]
            self.assertEqual(set(files[files.index("--") + 1:]), release.SOURCES |
                             {"hub/server.js", "web/app.js", "mac/Launcher/App.swift"})
            self.assertFalse(any(str(p).startswith(("scratch/", "spare/", "other/")) for p in files))

    def test_prior_full_release_must_be_complete_and_verified_for_migration(self):
        with checkout() as root:
            folder = root / "releases"
            original = fixture(folder, b"old")
            self.assertEqual(len(original), 6)
            for name in original:
                path = folder / name
                data = path.read_bytes()
                path.write_bytes(b"tampered")
                with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
                    release.checksums(folder, allow_legacy=True)
                path.unlink()
                with self.assertRaises(ValueError):
                    release.checksums(folder, allow_legacy=True)
                path.write_bytes(data)
            with (folder / "SHA256SUMS").open("a") as manifest:
                manifest.write("a" * 64 + "  obsolete.zip\n")
            with self.assertRaisesRegex(ValueError, "Invalid or duplicate checksum"):
                release.checksums(folder, allow_legacy=True)

    @unittest.skipUnless(sys.platform == "darwin", "Darwin atomic directory exchange")
    def test_verified_migration_is_atomic_and_only_retires_expected_files(self):
        with checkout() as root:
            folder = root / "releases"
            fixture(folder,b"old")
            (folder / "Luma-AI-prompt.txt").write_bytes(b"prior")
            old = release.checksums(folder, allow_legacy=True)

            def candidate(work, commit, signing, *, initial):
                self.assertIsNone(signing)
                stage = work / "release"
                return stage, fixture(stage, b"new")

            with patch.object(release, "head", return_value="main"), patch.object(release, "build", candidate):
                release.refresh(check_only=True)
                self.assertEqual(release.checksums(folder, allow_legacy=True), old)
                release.refresh()
            self.assertEqual(len(release.checksums(folder)), 6)
            installer.verify_hashes(folder)
            self.assertEqual(len(list(folder.iterdir())), 8)
            work = root / "tmp" / release.WORK
            self.assertEqual(list(work.iterdir()), [work / release.MARKER])

    def test_head_rejects_other_branches_and_dirty_or_untracked_sources(self):
        for branch, status in [(b"work", b""), (b"main", b"?? new.js\0"), (b"main", b"M  changed.js\0")]:
            with patch.object(release, "git", side_effect=[bytes(release.ROOT), branch, status]):
                with self.assertRaises(ValueError):
                    release.head()

    def test_recheck_before_exchange_includes_current_files(self):
        with checkout() as root:
            folder = root / "releases"
            fixture(folder,b"old")
            changed = folder / release.WIN

            def candidate(work, commit, signing, *, initial):
                self.assertIsNone(signing)
                changed.write_bytes(b"new data")
                stage = work / "release"
                return stage, fixture(stage, b"new")

            with patch.object(release, "head", return_value="main"), patch.object(release, "build", candidate), \
                    patch.object(release, "swap") as exchange:
                with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
                    release.refresh()
                exchange.assert_not_called()
            self.assertEqual(changed.read_bytes(), b"new data")

    def test_archive_checks_members_and_private_data(self):
        with checkout() as root:
            package = root / "Luma-App-Icons.zip"
            for extra, payload in [("../draft", b"x"), ("state/luma.json", b"x"), ("extra", b"-----BEGIN PRIVATE KEY-----")]:
                with zipfile.ZipFile(package, "w") as archive:
                    for name in ("Luma.icns", "Luma.ico", "Luma.png"):
                        archive.writestr(name, b"icon")
                    archive.writestr(extra, payload)
                with self.assertRaises(ValueError):
                    release.verify_archive(package)

    def test_portable_archives_include_exact_luma_license_and_separate_notices(self):
        with checkout() as root, patch.object(coordinator, "ROOT", root):
            notice = b"MIT fixture\n"
            (root / "LICENSE").write_bytes(notice)
            win = root / "windows/build/release"
            win.mkdir(parents=True)
            for name in release.WINDOWS_INPUTS:
                (win / name).write_bytes(b"third-party")
            (win / "Luma.exe").write_bytes(b"MZ" + bytes(58) + b"\x40\0\0\0PE\0\0\x64\x86")
            (root / "windows/Luma.ico").write_bytes(b"icon")
            (root / "site/public").mkdir(parents=True)
            (root / "site/public/icon-512.png").write_bytes(b"image")
            runtime = ("hub/server.js", "web/index.html")
            for name in runtime:
                (root / name).parent.mkdir()
                (root / name).write_bytes(b"source")
            shared = {"coordinator/" + name: b"source" for name in (*runtime, "package.json")}
            for target in ("win-x64", "linux-x64", "linux-arm64"):
                with self.subTest(target=target), patch.object(coordinator, "runtime", return_value=(b"node", b"node notice")):
                    path = coordinator.build(target, None, shared, root)
                    release.verify_archive(path, root, runtime)
                    unpacked = root / target
                    unpacked.mkdir()
                    installer.unpack(path, unpacked)
                    base = unpacked if target == "win-x64" else unpacked / path.name.removesuffix(".tar.gz")
                    self.assertEqual((base / "Luma-LICENSE.txt").read_bytes(), notice)
                    self.assertEqual((base / "coordinator/Node-LICENSE.txt").read_bytes(), b"node notice")
                    if target == "win-x64":
                        self.assertEqual((base / "Desktop-LICENSE.txt").read_bytes(), b"third-party")
                    (root / "LICENSE").write_bytes(b"new license")
                    with self.assertRaisesRegex(ValueError, "Stale packaged file.*Luma-LICENSE"):
                        release.verify_archive(path)
                    (root / "LICENSE").write_bytes(notice)

    def test_mac_archive_requires_license_inside_resources(self):
        self.assertIn("LICENSE", release.SOURCES)
        with checkout() as root:
            path = root / release.MAC
            (root / "LICENSE").write_bytes(b"MIT fixture")
            prefix, entries = release.required(path.name)
            for license_path in ("Luma-LICENSE.txt", "Luma.app/Contents/Resources/Luma-LICENSE.txt"):
                with zipfile.ZipFile(path, "w") as archive:
                    for name in entries:
                        archive.writestr(name, b"placeholder")
                    for name in ("hub/server.js", "web/index.html", "package.json", "node", "Node-LICENSE.txt"):
                        archive.writestr(prefix + name, b"placeholder")
                    archive.writestr(license_path, b"MIT fixture")
                if "/" in license_path:
                    release.verify_archive(path)
                else:
                    with self.assertRaisesRegex(ValueError, "Missing release contents"):
                        release.verify_archive(path)

    def test_desktop_archive_rejects_nested_installers(self):
        with checkout() as root:
            (root / "LICENSE").write_bytes(b"fixture")
            package = root / release.WIN
            prefix, required = release.required(release.WIN)
            for name, payload in [("old.pkg", b"unused"), ("other.msi", b"unused")]:
                with zipfile.ZipFile(package, "w") as archive:
                    for entry in required - {name}:
                        archive.writestr(entry, b"placeholder")
                    archive.writestr(name, payload)
                with self.assertRaisesRegex(ValueError, "nested installer"):
                    release.verify_archive(package)

    def test_private_staging_only_copies_verified_mac_and_windows_zips(self):
        with checkout() as root:
            packages = root / "releases"
            fixture(packages, b"desktop")
            stage = root / "scripts/stage-installers.sh"
            stage.parent.mkdir()
            stage.write_bytes(script.with_name(stage.name).read_bytes())
            home = root / "synthetic home"
            destination = home / "Installers"
            destination.mkdir(parents=True)
            keep = destination / "unrelated"
            keep.write_bytes(b"keep")

            def run():
                return subprocess.run(["/bin/bash", stage], cwd=root, capture_output=True, timeout=10,
                                      env={"HOME": str(home), "LUMA_HOME": str(home), "PATH": "/usr/bin:/bin"})

            windows = packages / release.WIN
            data = windows.read_bytes()
            windows.write_bytes(b"invalid")
            self.assertNotEqual(run().returncode, 0)
            self.assertEqual(list(destination.iterdir()), [keep])
            windows.write_bytes(data)
            result = run()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual({item.name for item in destination.iterdir()}, {release.MAC, release.WIN, keep.name})
            self.assertEqual(keep.read_bytes(), b"keep")
            for name in (release.MAC, release.WIN):
                self.assertEqual(release.digest(packages / name), release.digest(destination / name))

    def test_initial_build_never_replaces_existing_downloads(self):
        with checkout() as root:
            current = root / "releases"

            def staged(work, *_, initial):
                self.assertTrue(initial)
                folder = work / "release"
                return folder, fixture(folder, b"new")

            with patch.object(release, "head", return_value="revision"), patch.object(release, "build", side_effect=staged):
                release.refresh(initial=True)
                hashes = release.checksums(current)
                with self.assertRaisesRegex(ValueError, "absent releases"):
                    release.refresh(initial=True)
                self.assertEqual(release.checksums(current), hashes)

    def test_failed_and_check_only_builds_keep_previous_set_and_release_lock(self):
        with checkout() as root:
            current = root / "releases"
            old = fixture(current, b"old")

            def staged(work, *_, initial):
                self.assertFalse(initial)
                with self.assertRaisesRegex(ValueError, "already running"):
                    release.refresh()
                folder = work / "release"
                return folder, fixture(folder, b"new")

            with patch.object(release, "head", return_value="revision"), patch.object(release, "build", side_effect=staged):
                with patch.object(release, "swap", side_effect=OSError("interrupted")):
                    with self.assertRaises(OSError):
                        release.refresh()
                    release.refresh(check_only=True)
                self.assertEqual(release.checksums(current), old)
                work = root / "tmp" / release.WORK
                self.assertEqual(list(work.iterdir()), [work / release.MARKER])
                with patch.object(release, "head", side_effect=["revision", "different"]):
                    with self.assertRaisesRegex(ValueError, "changed"):
                        release.refresh()
                self.assertEqual(release.checksums(current), old)

    def test_recovers_only_a_stamped_fixed_stage_and_never_follows_nested_links(self):
        with checkout() as root:
            old = fixture(root / "releases", b"old")
            outside = root / "other"
            outside.mkdir()
            keep = outside / "keep"
            keep.write_text("unrelated")
            temp = root / "tmp"
            temp.mkdir()
            work = temp / release.WORK
            with (temp / "test-lock").open("wb") as lock, release.workspace(lock) as scratch:
                self.assertEqual(scratch, work)
            # Simulate a killed build with partially written outputs.
            identity = work.stat().st_ino
            for entry in ("source", "extras", "release", "temp"):
                (work / entry).mkdir()
                (work / entry / "partial").write_bytes(b"partial")
            (work / "source.tar").write_bytes(b"unfinished")
            (work / "temp" / "link").symlink_to(outside, target_is_directory=True)
            (work / ".child").write_text("456789")
            sibling = temp / "luma-release-other"
            sibling.mkdir()

            def staged(active, *_, initial):
                self.assertFalse(initial)
                self.assertEqual(active.stat().st_ino, identity)
                self.assertEqual(set(active.iterdir()), {work / release.MARKER, work / "temp"})
                self.assertEqual(list((active / "temp").iterdir()), [])
                raise ValueError("synthetic build failure")

            with patch.object(release, "head", return_value="revision"), patch.object(release, "build", staged), \
                    patch.object(release.os, "killpg", side_effect=ProcessLookupError) as check:
                with self.assertRaisesRegex(ValueError, "synthetic build failure"):
                    release.refresh()
                check.assert_called_once_with(456789, 0)
            self.assertEqual(release.checksums(root / "releases"), old)
            self.assertEqual(keep.read_text(), "unrelated")
            self.assertTrue(sibling.is_dir())
            self.assertEqual(list(work.iterdir()), [work / release.MARKER])

    def test_invalid_marker_unknown_files_and_linked_stage_refuse_recovery_before_any_deletion(self):
        with checkout() as root:
            fixture(root / "releases", b"old")
            work = root / "tmp" / release.WORK
            work.mkdir(mode=0o700, parents=True)
            marker, payload = work / release.MARKER, work / "source.tar"
            payload.write_text("keep")
            with patch.object(release, "head", return_value="revision"), patch.object(release, "build") as build:
                with self.assertRaisesRegex(ValueError, "Missing release workspace marker"):
                    release.refresh()
                marker.write_bytes(b"x" * len(release.owner_stamp(work)))
                marker.chmod(0o600)
                with self.assertRaisesRegex(ValueError, "Invalid release workspace marker"):
                    release.refresh()
                marker.write_bytes(release.owner_stamp(work))
                unknown = work / "unknown"
                unknown.write_text("unrelated")
                with self.assertRaisesRegex(ValueError, "Unexpected release workspace contents"):
                    release.refresh()
                self.assertEqual(unknown.read_text(), "unrelated")
                unknown.unlink()
                (work / "source").symlink_to(root / "releases", target_is_directory=True)
                with self.assertRaisesRegex(ValueError, "Unexpected release workspace contents"):
                    release.refresh()
                (work / "source").unlink()
                moved = work.rename(root / "moved")
                work.symlink_to(moved, target_is_directory=True)
                with self.assertRaisesRegex(ValueError, "Unsafe release workspace"):
                    release.refresh()
                build.assert_not_called()
                self.assertEqual(payload.read_text(), "keep")

    def test_live_process_or_mounted_image_keeps_all_scratch_intact(self):
        with checkout() as root:
            temp = root / "tmp"
            temp.mkdir()
            with (temp / "test-lock").open("wb") as lock, release.workspace(lock) as work:
                self.assertIsNotNone(release.ACTIVE.get())
            child = work / ".child"
            child.write_text("98765")
            source = work / "source"
            source.mkdir()
            with patch.object(release.os, "killpg", return_value=None) as check:
                with self.assertRaisesRegex(ValueError, "still active"):
                    release.clear_work(work)
                check.assert_called_once_with(98765, 0)
            child.unlink()
            volume = work / "temp" / "mount"
            volume.mkdir(parents=True)
            with patch.object(Path, "is_mount", lambda p: p == volume):
                with self.assertRaisesRegex(ValueError, "Eject"):
                    release.clear_work(work)
            self.assertTrue(source.is_dir())
            self.assertTrue(volume.is_dir())

    def test_child_inherits_release_lock_and_private_temp(self):
        with checkout() as root:
            temp = root / "tmp"
            temp.mkdir()
            with (temp / "test-lock").open("wb") as lock, release.workspace(lock) as work:
                program = ("import os,sys; os.fstat(int(sys.argv[1])); print(os.environ['TMPDIR'])")
                value = release.command([sys.executable, "-c", program, str(lock.fileno())], root, capture=True)
                self.assertEqual(os.fsdecode(value.strip()), str(work / "temp"))
                self.assertFalse((work / ".child").exists())

    def test_only_completed_runtime_files_leave_scratch(self):
        with checkout() as root:
            temp = root / "tmp"
            temp.mkdir()
            cache = temp / "pool-node"
            cache.mkdir()
            names = ["node-v1.2.3-" + n for n in ("win-x64.zip", "linux-x64.tar.xz", "linux-arm64.tar.xz")]
            (cache / names[0]).write_text("cached")
            with (temp / "test-lock").open("wb") as lock, release.workspace(lock) as work:
                source = work / "source"
                (source / "scripts").mkdir(parents=True)
                (source / "scripts/package-coordinator.py").write_text('NODE = "v1.2.3"')

                def package(*_, **kwargs):
                    local = source / "tmp/pool-node"
                    self.assertTrue((local / names[0]).samefile(cache / names[0]))
                    (local / "partial").mkdir()
                    for name in names[1:]:
                        (local / name).write_text("new")

                with patch.object(release, "command", package):
                    release.package_coordinator(source)
            self.assertEqual(sorted(p.name for p in cache.iterdir()), sorted(names))
            self.assertEqual((cache / names[0]).read_text(), "cached")

    @unittest.skipUnless(sys.platform == "darwin", "Darwin atomic directory exchange")
    def test_atomic_exchange_and_duplicate_cleanup_on_private_fixture(self):
        with checkout() as root:
            current, stage, duplicates = (root / d for d in ("releases", "staging", "pool-builds"))
            old, new = fixture(current, b"old"), fixture(stage, b"new")
            duplicates.mkdir()
            (duplicates / release.WIN).write_bytes((stage / release.WIN).read_bytes())
            unrelated = duplicates / "Luma-Linux-arm64.tar.gz"
            unrelated.write_bytes(b"keep")
            release.swap(stage, current)
            self.assertEqual(release.checksums(current), new)
            self.assertEqual(release.checksums(stage), old)
            release.clean_duplicates(duplicates, old, new)
            self.assertFalse((duplicates / release.WIN).exists())
            self.assertEqual(unrelated.read_bytes(), b"keep")


if __name__ == "__main__":
    unittest.main()

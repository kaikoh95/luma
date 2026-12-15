"""Offline release tests using only disposable directories and synthetic payloads."""
from contextlib import contextmanager
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.dont_write_bytecode = True
script = Path(__file__).resolve().parents[1] / "scripts/build-release.py"
spec = importlib.util.spec_from_file_location("build_release", script)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def fixture(folder, payload):
    folder.mkdir()
    for name in release.CORE | release.EXTRA:
        (folder / name).write_bytes(payload + name.encode("ascii"))
    release.write_core(folder)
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

    def test_mac_signing_inputs(self):
        import plistlib
        for path in ("mac/Launcher/Info.plist", "mac/Launcher/Luma.entitlements"):
            self.assertIn(path, release.SOURCES)
        entitlements = plistlib.loads((script.parent.parent / "mac/Launcher/Luma.entitlements").read_bytes())
        self.assertEqual(entitlements, {"com.apple.security.device.audio-input": True})


    def ios_fixture(self, root):
        source, current, stage = (root / name for name in ("source", "releases", "stage"))
        (source / "ios/Tools").mkdir(parents=True)
        stage.mkdir()
        fixture(current, b"old")
        for name in ("ios/package-ipa.sh", "ios/Tools/Package.py", "ios/Chat.swift"):
            (source / name).write_text("abc")

        def archive(folder):
            with zipfile.ZipFile(folder / release.IOS_SOURCE, "w") as z:
                for path in (source / "ios").rglob("*"):
                    if path.is_file():
                        z.write(path, path.relative_to(source))

        archive(current)
        release.write_core(current)
        return source, current, stage, release.checksums(current), archive

    def test_ios_reuses_verified_pair_only_with_matching_sources(self):
        with checkout() as root:
            source, current, stage, hashes, _ = self.ios_fixture(root)
            with patch.object(release, "command") as run:
                mobile = release.stage_ios(source, current, hashes, stage)
                run.assert_not_called()
            self.assertEqual(mobile, {name: hashes[name] for name in release.IOS})
            (current / "Luma-iOS-unsigned.ipa").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "Mobile input changed"):
                release.stage_ios(source, current, hashes, stage)

    def test_ios_rebuild_is_device_only_and_isolated_from_live_artifacts(self):
        with checkout() as root:
            source, current, stage, hashes, archive = self.ios_fixture(root)
            (source / "ios/Chat.swift").write_text("def")

            def build(argv, cwd, **kwargs):
                self.assertEqual(argv, ["/bin/bash", "ios/package-ipa.sh", "--release"])
                self.assertEqual(cwd, source)
                made = source / "releases"
                made.mkdir()
                archive(made)
                (made / "Luma-iOS-unsigned.ipa").write_bytes(b"device")

            with patch.object(release, "command", side_effect=build):
                mobile = release.stage_ios(source, current, hashes, stage)
            self.assertTrue(all(mobile[name] != hashes[name] for name in release.IOS))
            self.assertEqual(release.checksums(current), hashes)

    def test_ios_rejects_an_outdated_source_allowlist(self):
        with checkout() as root:
            source, current, stage, hashes, archive = self.ios_fixture(root)
            made = source / "releases"
            made.mkdir()
            archive(made)
            (made / "Luma-iOS-unsigned.ipa").write_bytes(b"device")
            (source / "ios/New.swift").write_text("new")
            with patch.object(release, "command"), self.assertRaisesRegex(ValueError, "allowlist"):
                release.stage_ios(source, current, hashes, stage)
            self.assertEqual(list(stage.iterdir()), [])
            self.assertEqual(release.checksums(current), hashes)

    def test_head_rejects_other_branches_and_dirty_or_untracked_sources(self):
        for branch, status in [(b"work", b""), (b"main", b"?? new.js\0"), (b"main", b"M  changed.js\0")]:
            with patch.object(release, "git", side_effect=[bytes(release.ROOT), branch, status]):
                with self.assertRaises(ValueError):
                    release.head()

    def test_only_the_old_android_hash_may_be_superseded(self):
        with checkout() as root:
            folder = root / "releases"
            original = fixture(folder, b"old")
            (folder / release.ANDROID).write_bytes(b"rebuilt")
            with self.assertRaises(ValueError):
                release.checksums(folder)
            self.assertEqual(release.checksums(folder, rebuilding=True)[release.MAC], original[release.MAC])
            (folder / "Luma-iOS-unsigned.ipa").write_bytes(b"modified")
            with self.assertRaises(ValueError):
                release.checksums(folder, rebuilding=True)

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

    def test_apk_uses_build_tools_and_checks_package_launcher_and_version(self):
        with checkout() as root:
            (root / "package.json").write_text(json.dumps({"version": "1.2.3"}))
            valid = b"package: name='app.luma' versionCode='5' versionName='1.2.3'\nlaunchable-activity: name='app.luma.MainActivity'"
            with patch.object(release, "command", side_effect=[None, None, valid]) as cmd:
                release.check_android(root / release.ANDROID, root)
                self.assertEqual([args.args[0][0].name for args in cmd.call_args_list], ["zipalign", "apksigner", "aapt2"])
            for bad in (b"app.luma", b"1.2.3", b"MainActivity"):
                with patch.object(release, "command", side_effect=[None, None, valid.replace(bad, b"other")]):
                    with self.assertRaises(ValueError):
                        release.check_android(root / release.ANDROID, root)

    def test_failed_and_check_only_builds_keep_previous_set_and_release_lock(self):
        with checkout() as root:
            current = root / "releases"
            old = fixture(current, b"old")

            def staged(work, *_):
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

            def staged(active, *_):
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

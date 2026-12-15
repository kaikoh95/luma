"""Offline release tests using only disposable directories and synthetic payloads."""
from contextlib import contextmanager
import importlib.util
import json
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
                self.assertFalse(list((root / "tmp").glob("luma-release-*")))
                with patch.object(release, "head", side_effect=["revision", "different"]):
                    with self.assertRaisesRegex(ValueError, "changed"):
                        release.refresh()
                self.assertEqual(release.checksums(current), old)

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

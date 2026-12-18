"""Run only the wrapper scripts with disposable stand-ins for all build tools."""
import fcntl
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[1]


def executable(path, text="exit 0"):
    path.write_text("#!/bin/bash\nset -eu\n" + text + "\n")
    path.chmod(0o755)


class LocalBuildScripts(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.tools = self.root / "tools"
        self.tools.mkdir()
        self.env = {"PATH": f"{self.tools}:/usr/bin:/bin", "HOME": temp.name, "TMPDIR": temp.name}
        for name in ("dotnet", "curl", "tar", "xcrun", "codesign", "node"):
            executable(self.tools / name, "exit 99")

    def invoke(self, script, *args, ok=True):
        result = subprocess.run(["/bin/bash", script, *args], cwd=self.root, env=self.env,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)

    def mac(self):
        for name in ("hub", "web", "mac/Action", "mac/Launcher"):
            (self.root / name).mkdir(parents=True)
        mac = self.root / "mac"
        shutil.copyfile(ROOT / "mac/test.sh", mac / "test.sh")
        (mac / "Tests").mkdir()
        shutil.copyfile(ROOT / "mac/Tests/SigningTests.py", mac / "Tests/SigningTests.py")
        shutil.copyfile(ROOT / "mac/signing.py", mac / "signing.py")
        for name in ("hub/server.js", "web/app.js", "web/app.css", "web/index.html", "web/luma.icns",
                     "web/favicon.png", "web/orb.png", "web/inter.woff2", "web/inter-LICENSE.txt",
                     "web/lucide-LICENSE.txt", "package.json", "package-lock.json", "mac/Action/Action.swift",
                     "mac/Launcher/App.swift", "mac/ProviderKey.swift", "mac/Transcribe.swift", "hub/Intelligence.swift"):
            (self.root / name).write_text("fixture")
        (mac / "Launcher/Info.plist").write_bytes(plistlib.dumps(
            {"CFBundleShortVersionString": "1.0", "CFBundleVersion": "9"}))
        executable(mac / "build.sh", """
test "$#" -eq 0
echo build >> calls
app=bin/Luma.app/Contents
mkdir -p "$app/MacOS" "$app/Resources"
cp Launcher/Info.plist "$app/Info.plist"
cp ../web/luma.icns "$app/Resources/luma.icns"
rm -f "$app/Resources/node"
echo /usr/bin/true > "$app/Resources/node-path"
for out in bin/luma-action bin/luma-credentials bin/luma-intelligence bin/luma-transcribe "$app/MacOS/Luma"; do
    printf '#!/bin/bash\\nexit 0\\n' > "$out"
    chmod +x "$out"
done""")
        (mac / "sdk/System/Library/Frameworks/FoundationModels.framework").mkdir(parents=True)
        executable(self.tools / "xcrun", """
if [[ "$1" == --sdk ]]; then echo "$PWD/sdk"; exit; fi
test "$1" = swiftc
while [[ "$1" != -o ]]; do shift; done
ln -s /usr/bin/true "$2" """)
        for name in ("codesign", "node"):
            executable(self.tools / name)
        return mac

    def test_mac_reuses_current_build_and_rebuilds_stale_version_or_helper(self):
        mac = self.mac()
        app = mac / "bin/Luma.app/Contents"
        self.invoke("mac/test.sh", "--desktop")
        (self.root / "web/app.js").write_text("changed development source")
        self.invoke("mac/test.sh", "--web")
        self.assertEqual((mac / "calls").read_text().count("build"), 1)
        (app / "Info.plist").write_bytes(plistlib.dumps(
            {"CFBundleShortVersionString": "1.0", "CFBundleVersion": "8"}))
        self.invoke("mac/test.sh")
        self.assertEqual((mac / "calls").read_text().count("build"), 2)
        for i, output in enumerate(("luma-action", "luma-credentials", "luma-intelligence", "luma-transcribe",
                                    "Luma.app/Contents/MacOS/Luma"), start=3):
            os.utime(mac / "bin" / output, (1, 1))
            self.invoke("mac/test.sh", "--desktop")
            self.assertEqual((mac / "calls").read_text().count("build"), i)

    def test_mac_checks_bundled_bytes_even_with_older_source_timestamp(self):
        mac = self.mac()
        self.invoke("mac/test.sh")
        resource = mac / "bin/Luma.app/Contents/Resources"
        executable(resource / "node")
        for folder in ("hub", "web"):
            shutil.copytree(self.root / folder, resource / folder)
        self.invoke("mac/test.sh", "--web")
        self.assertEqual((mac / "calls").read_text().count("build"), 1)
        source = self.root / "hub/server.js"
        source.write_text("new source")
        os.utime(source, (1, 1))
        self.invoke("mac/test.sh", "--hub")
        self.invoke("mac/test.sh", "--web")
        self.assertEqual((mac / "calls").read_text().count("build"), 2)

    def windows(self):
        base = self.root / "windows"
        (self.root / "LICENSE").write_text("MIT fixture")
        build = base / "build"
        (build / "release").mkdir(parents=True)
        shutil.copyfile(ROOT / "windows/build-mac.sh", base / "build-mac.sh")
        (base / "README.md").write_text("README")
        (base / "local-sdk.sh").write_text('export PATH="$PWD/build/dotnet:$PATH"\n')
        for name in ("windowsdesktop.app.runtime.win-x64/10.0.16/LICENSE",
                     "netcore.app.runtime.win-x64/10.0.16/LICENSE.TXT",
                     "netcore.app.runtime.win-x64/10.0.16/THIRD-PARTY-NOTICES.TXT"):
            path = build / "packages" / ("microsoft." + name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("notice")
        executable(self.tools / "curl", 'echo fixture > build/sdk.tar.gz')
        executable(self.tools / "tar", 'cp ../tools/fake-dotnet build/dotnet/dotnet')
        executable(self.tools / "fake-dotnet", 'echo current > build/release/Luma.exe')
        executable(self.tools / "shasum", """
if [[ "$2" == 512 ]]; then
    read -r digest archive
    [[ "${#digest}" == 128 && "$archive" == build/sdk.tar.gz && "$(cat "$archive")" == fixture ]]
fi""")
        (build / "release/unknown.txt").write_text("unrelated")
        self.archive = build / "Luma-Windows-x64.zip"
        self.next = build / ".Luma-Windows-x64.next.zip"
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("obsolete.txt", "old bytes")
        return build

    def test_windows_only_packages_six_outputs_and_drops_only_verified_archives(self):
        build = self.windows()
        shutil.copyfile(self.archive, self.next)
        self.invoke("windows/build-mac.sh")
        self.assertFalse(self.next.exists())
        self.assertFalse((build / "sdk.tar.gz").exists())
        self.assertTrue((build / "dotnet/dotnet").is_file())
        self.assertTrue((build / "release/unknown.txt").is_file())
        with zipfile.ZipFile(self.archive) as archive:
            self.assertEqual(set(archive.namelist()), {"Luma.exe", "README.md", "Luma-LICENSE.txt", "Desktop-LICENSE.txt",
                                                       "Runtime-LICENSE.txt", "Third-party-notices.txt"})
            self.assertEqual(archive.read("Luma-LICENSE.txt"), b"MIT fixture")
            self.assertEqual(archive.read("Luma.exe"), b"current\n")
        (build / "sdk.tar.gz").write_text("unrelated")
        self.invoke("windows/build-mac.sh")
        self.assertEqual((build / "sdk.tar.gz").read_text(), "unrelated")

    def test_windows_compiler_and_tests_do_not_inherit_the_publish_lock(self):
        build = self.windows()
        check = 'if (true >&9) 2>/dev/null; then echo "inherited publish lock" >&2; exit 1; fi\n'
        executable(self.tools / "fake-dotnet", check + 'echo current > build/release/Luma.exe')
        executable(self.tools / "node", check + 'touch build/tested')
        self.invoke("windows/build-mac.sh", "--test")
        self.assertTrue((build / "tested").is_file())
        with (build / ".publish.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_windows_keeps_the_previous_zip_and_archive_on_failure(self):
        build = self.windows()
        original = self.archive.read_bytes()
        executable(self.tools / "zip", "echo partial")
        self.invoke("windows/build-mac.sh", ok=False)
        self.assertEqual(self.archive.read_bytes(), original)
        self.assertFalse(self.next.exists())
        self.assertTrue((build / "sdk.tar.gz").exists())
        (self.tools / "zip").unlink()
        self.next.symlink_to(self.archive)
        self.invoke("windows/build-mac.sh", ok=False)
        self.assertEqual(self.archive.read_bytes(), original)
        self.next.unlink()
        with (build / ".publish.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.invoke("windows/build-mac.sh", ok=False)
            self.assertEqual(self.archive.read_bytes(), original)
        self.invoke("windows/build-mac.sh")
        self.assertFalse((build / "sdk.tar.gz").exists())


if __name__ == "__main__":
    unittest.main()

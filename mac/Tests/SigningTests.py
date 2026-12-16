"""Offline signing policy tests. No personal Keychain identities or account access."""
from contextlib import contextmanager
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import signing

TEAM = 'A1BC2DE3FG'
DEV = '1A' * 20
DIST = '2B' * 20
FAKE = f"""
  1) {DEV} "Apple Development: Example (EXAMPLE123)"
  2) {DIST} "Developer ID Application: Example ({TEAM})"
  3) {'3C'*20} "Developer ID Installer: Example ({TEAM})"
  4) {'4D'*20} "Developer ID Application: Example ({TEAM})" (CSSMERR_TP_CERT_EXPIRED)
  5) {'5E'*20} "Developer ID Application: Example (ZZZZZZZZZZ)"
"""


@contextmanager
def bundle():
    with tempfile.TemporaryDirectory() as directory:
        base = Path(directory) / "Luma.app"
        folder = base / "Contents/Resources/mac/bin"
        folder.mkdir(parents=True)
        for name in signing.HELPERS:
            (folder / name).write_bytes(b"test helper")
        (base / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleExecutable": "Luma", "CFBundleIdentifier": signing.APP_ID}))
        yield base


class SigningTests(unittest.TestCase):
    def test_exact_identity_and_signing_class(self):
        self.assertEqual(signing.identity(TEAM, None, FAKE), DIST)
        self.assertEqual(signing.identity(None, DEV.lower(), FAKE), DEV)
        for team, fingerprint in [(None, DIST), (None, '1A'), ('-a', None), ('Z'*9+'0', None)]:
            with self.subTest(team=team, fingerprint=fingerprint), self.assertRaises(ValueError):
                signing.identity(team, fingerprint, FAKE)

    def test_ambiguous_or_missing_identity_stops_before_signing(self):
        for text in ['', FAKE + FAKE.replace(DIST, 'C' * 40)]:
            with self.assertRaisesRegex(ValueError, 'one valid'):
                signing.identity(TEAM, None, text)

    def test_own_helpers_first_and_runtime_preserved(self):
        with bundle() as app, patch.object(signing, 'codesign') as sign, patch.object(signing, 'check') as check:
            signing.sign(app, DIST, TEAM)
            calls = [call.args for call in sign.call_args_list]
            self.assertEqual([args[-1].name for args in calls], [*signing.HELPERS, 'Luma.app'])
            for args in calls:
                self.assertIn('--timestamp', args)
                self.assertIn('runtime', args)
                self.assertIn(DIST, args)
                self.assertNotIn('--deep', args)
                self.assertEqual('--entitlements' in args, args[-1] == app)
            check.assert_called_once_with(app, TEAM, DIST, None)

    def test_helper_verification_can_block_outer_signature(self):
        with bundle() as app, patch.object(signing, 'codesign') as signer, patch.object(signing, 'verify') as verify:
            verify.side_effect = ValueError("Helper verification failed")
            with self.assertRaisesRegex(ValueError, 'Helper'):
                signing.check(app, TEAM)
            self.assertEqual(verify.call_args.args[0].name, 'luma-action')
            self.assertIn(TEAM, verify.call_args.args[1])
            self.assertIn('anchor apple generic', verify.call_args.args[1])
            self.assertEqual(signer.call_args.args[-1], app)

    def test_no_unknown_or_linked_code(self):
        with bundle() as app:
            helpers = app / 'Contents/Resources/mac/bin'
            helper = helpers / 'luma-action'
            helper.unlink()
            helper.symlink_to(helpers / 'luma-credentials')
            with self.assertRaises(ValueError):
                signing.components(app)
            (helpers / 'new-helper').touch()
            with self.assertRaisesRegex(ValueError, 'Unknown'):
                signing.components(app)

    def test_both_directions_and_every_component(self):
        with bundle() as previous, bundle() as current, patch.object(signing, 'verify') as verify, \
                patch.object(signing, 'designated', side_effect=str):
            signing.continuity(previous, current)
            before, after = signing.components(previous), signing.components(current)
            self.assertEqual(verify.call_count, len(before) * 2)
            for identifier in before:
                verify.assert_any_call(after[identifier], str(before[identifier]))
                verify.assert_any_call(before[identifier], str(after[identifier]))
            verify.side_effect = [None, ValueError('Changed signer')]
            with self.assertRaisesRegex(ValueError, 'Changed signer'):
                signing.continuity(previous, current)

    def test_ad_hoc_requirement_is_never_a_match(self):
        for profile in ['# designated => cdhash H"1234"', 'designated => cdhash H"1234"', '']:
            with patch.object(signing, 'codesign', return_value=profile), self.assertRaises(ValueError):
                signing.designated(Path('test'))


if __name__ == '__main__':
    unittest.main()

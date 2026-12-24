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
            check.assert_called_once_with(app, TEAM, DIST, None, local=False)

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

    def test_peer_helper_and_node_signing_order(self):
        """python3 mac/Tests/SigningTests.py passes (plain, no lock), with the helper in the closed list, Node signed before the app, and an unknown helper still refused"""
        self.assertIn('luma-peer', signing.HELPERS)
        self.assertEqual(list(signing.HELPERS), sorted(signing.HELPERS))
        for team, timestamp in [(TEAM, '--timestamp'), (None, '--timestamp=none')]:
            with bundle() as app, patch.object(signing, 'codesign') as sign, patch.object(signing, 'check'):
                (app / 'Contents/Resources/node').write_bytes(b'node')
                signing.sign(app, DIST, team)
                calls = [call.args for call in sign.call_args_list]
                self.assertEqual([args[-1].name for args in calls], [*signing.HELPERS, 'node', 'Luma.app'])
                node = calls[-2]
                self.assertEqual(node[-1], app / 'Contents/Resources/node')
                self.assertEqual(node[node.index('--identifier') + 1], 'node')
                self.assertEqual(node[node.index('--options') + 1], 'runtime')
                self.assertIn(timestamp, node)
                self.assertIn(DIST, node)
                self.assertEqual(node[node.index('--entitlements') + 1],
                                 Path(signing.__file__).parent / 'Launcher/Node.entitlements')
        with bundle() as app, patch.object(signing, 'codesign') as sign:
            (app / 'Contents/Resources/node').symlink_to(app / 'Contents/Info.plist')
            with self.assertRaisesRegex(ValueError, 'linked node'):
                signing.sign(app, DIST, TEAM)
            sign.assert_not_called()
            (app / 'Contents/Resources/mac/bin/new-helper').touch()
            with self.assertRaisesRegex(ValueError, 'Unknown'):
                signing.components(app)

    def test_app_before_without_peer_and_with_publisher_node(self):
        """an app before of today’s form (no luma-peer, Node with the signature of its publisher) passes check, continuity and local update. A new app without luma-peer, or with a bundled Node that the signer did not sign, is refused"""
        publisher = '9' * 40

        def published(path):
            return path.name == 'node' and path.read_bytes() == b'publisher'

        def verify(path, requirement):
            if published(path):
                raise ValueError('Not signed by the signer')

        with bundle() as previous, bundle() as current, patch.object(signing, 'codesign'), \
                patch.object(signing, 'leaf', side_effect=lambda path: publisher if published(path) else DEV) as leaf, \
                patch.object(signing, 'identity', return_value=DEV), \
                patch.object(signing, 'designated', side_effect=str), \
                patch.object(signing, 'verify', side_effect=verify) as verified:
            (previous / 'Contents/Resources/mac/bin/luma-peer').unlink(missing_ok=True)
            old_node = previous / 'Contents/Resources/node'
            old_node.write_bytes(b'publisher')
            node = current / 'Contents/Resources/node'
            node.write_bytes(b'ours')
            local = ['signing.py', 'sign', str(current), '--local-update', '--previous', str(previous)]

            signing.check(previous, fingerprint=DEV, before=True)
            signing.continuity(previous, current)
            with patch.object(sys, 'argv', local):
                signing.main()
            self.assertNotIn(old_node, [call.args[0] for call in verified.call_args_list])
            verified.assert_any_call(node, signing.apple_requirement('node'))
            signing.check(current, TEAM, DEV)
            verified.assert_any_call(node, signing.apple_requirement('node', TEAM))

            with self.assertRaisesRegex(ValueError, 'luma-peer'):
                signing.check(previous, fingerprint=DEV)
            node.write_bytes(b'publisher')
            with self.assertRaisesRegex(ValueError, 'Not signed'):
                signing.check(current, fingerprint=DEV)
            node.write_bytes(b'ours')
            leaf.side_effect = lambda path: publisher if path.name == 'node' else DEV
            with self.assertRaisesRegex(ValueError, 'node'):
                signing.check(current, fingerprint=DEV)
            node.unlink()
            node.mkdir()
            with self.assertRaisesRegex(ValueError, 'linked node'):
                signing.check(current, fingerprint=DEV)
            node.rmdir()
            (current / 'Contents/Resources/mac/bin/luma-peer').unlink()
            with self.assertRaisesRegex(ValueError, 'luma-peer'):
                signing.continuity(previous, current)

    def test_self_signed_demands_identifier_and_this_certificate(self):
        with bundle() as app, patch.object(signing, 'codesign') as codesign, \
                patch.object(signing, 'verify') as verify, patch.object(signing, 'leaf', return_value=DEV):
            signing.sign(app, DEV, keychain=Path('/own.keychain-db'))
            for call in codesign.call_args_list[:-1]:
                self.assertIn('--keychain', call.args)
                self.assertIn('--timestamp=none', call.args)
            for call in verify.call_args_list:
                self.assertNotIn('anchor', call.args[1])
                self.assertIn(f'certificate leaf = H"{DEV}"', call.args[1])
            verify.assert_any_call(app, f'identifier "{signing.APP_ID}" and certificate leaf = H"{DEV}"')

    def test_half_made_signing_folder_stops_untouched(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(signing, 'quiet') as quiet:
            folder = Path(directory) / 'signing'
            folder.mkdir()
            with self.assertRaisesRegex(ValueError, 'incomplete'):
                signing.local_identity(folder)
            quiet.assert_not_called()
            self.assertEqual(list(folder.iterdir()), [])


if __name__ == '__main__':
    unittest.main()

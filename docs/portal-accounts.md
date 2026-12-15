# Portal accounts with Supabase

Supabase Auth is optional. Without `supabase.json`, the [Mac portal installer](self-hosting.md#choose-portal-sign-in) uses direct Google sign-in. Both modes issue an encrypted, HttpOnly website cookie valid for up to eight hours. **Device access always requires a separate coordinator invitation and permissions.**

## Configure a project

Use a dedicated Supabase project for an independent account pool. Auth users and provider settings apply across the project. Creating a database schema does not isolate accounts. Luma uses [Supabase Auth](https://supabase.com/docs/guides/auth/managing-user-data) without creating application tables. Review existing project access before enabling a shared project.

1. In [URL Configuration](https://supabase.com/docs/guides/auth/redirect-urls), use `https://luma.kaikoh.io/` for the Site URL. Allow the exact redirects `https://luma.kaikoh.io/` and `https://luma.kaikoh.io/?auth=recovery`. Preserve the redirect destination in confirmation and reset emails.
2. For email and password, enable the email provider and **Confirm Email**. Disabling confirmation implicitly marks emails as confirmed. Set **Allow new users to sign up** according to the project’s registration policy. Leave anonymous login off. See [Auth settings](https://supabase.com/docs/guides/auth/general-configuration).
3. For public email delivery, configure and test [custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp). Supabase’s default sender restricts delivery to project team members. Keep unavailable flows hidden using the switches below.
4. For [Google through Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), authorize the JavaScript origin `https://luma.kaikoh.io` and the project’s exact OAuth redirect URI `https://<project-ref>.supabase.co/auth/v1/callback` in Google. Enter the OAuth client ID and secret in Supabase’s Google provider settings only.

## Select the methods Luma offers

Save the following template as `~/Library/Application Support/LumaPortal/supabase.json` with permissions `0600`. Replace both placeholders with the canonical HTTPS project URL, without a trailing slash, and its [publishable key](https://supabase.com/docs/guides/getting-started/api-keys). Luma exposes these values to the browser. Never put service-role keys, OAuth secrets, SMTP credentials, database passwords or tokens in this file or the repository.

```json
{
  "url": "https://<project-ref>.supabase.co",
  "publishableKey": "sb_publishable_<replace-with-public-key>",
  "email": true,
  "signup": false,
  "recovery": false,
  "google": false,
  "passkeys": false
}
```

This example allows existing confirmed users to sign in with a password. Enable at least one method. The switches control Luma’s interface. Enforce access policy in Supabase itself.

- Keep `signup: false` until registration, email confirmation and delivery work. Keep `recovery: false` until reset email and its callback work. Set both to false if SMTP or confirmation is unavailable. With `email: true`, omitting either switch enables its flow. Closing registration can still leave working recovery available for existing users.
- Set `google: true` after configuring the provider. Supabase handles this Google flow.
- [Passkeys are experimental](https://supabase.com/docs/guides/auth/passkeys). Enable them in Supabase with display name **Luma**, relying party ID `luma.kaikoh.io` and origin `https://luma.kaikoh.io`. Only set `passkeys: true` with this exact configuration. Keep a second sign-in method available. Changing the relying party ID invalidates enrolled passkeys.

## Verify and roll back

1. Save the previous provider settings privately. Run the [installation checks](self-hosting.md#test-and-deploy), including `./scripts/check-portal-macos.sh`, then `./scripts/portal-macos.sh`. Repeat installation after configuration changes.
2. In a fresh browser profile, check which buttons appear and test each enabled method. Complete Google in the initiating tab. Open the newest confirmation or reset link in the same browser profile within 30 minutes. To test passkeys, choose **Add a passkey** immediately after signing in, then sign out and sign back in with it.
3. Confirm the workspace has no device access before pairing. Luma checks a fresh access token with the configured project and requires a matching confirmed email and user ID. Passwords go directly to Supabase. The portal receives no refresh token. Existing direct Google cookies retain their original expiry. Luma keeps identities separate by provider, project and user ID, even for identical email addresses.
4. To roll back, restore the previous `supabase.json` or move it aside and restore the public `google-client-id` for direct Google. Rerun the installer and verify sign-in in a fresh browser. A session from another Supabase project will require a new sign-in. Leave the portal key and routing registry intact. Revoke device grants on the coordinator separately.

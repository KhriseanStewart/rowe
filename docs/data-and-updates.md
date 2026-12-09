# Data and update verification

Rowe uses the `rowe` schema on the shared Moppoo Supabase project. The desktop
client holds a publishable key and the signed-in person's session. It never
ships a service key or database password.

## Data audit

The December 8, 2026 audit found the tables and functions present, but the Data
API exposed only `public` and `graphql_public`. Every `schema('rowe')` call
failed with `PGRST106`. Migration `20261208231301_rowe_api_exposure.sql` adds
`rowe` to the existing PostgREST configuration and reloads it. It preserves the
authenticated-only grants and row-level policies. The fix is applied to the
hosted project, including its migration history.

All eleven Rowe tables have RLS enabled. `scripts/test-supabase-data.mjs` runs
39 hosted checks across account/profile/plan/usage calls, project and document
writes, all fifteen client RPCs, public directory reads, and cross-user and
anonymous access restrictions. It creates two isolated test accounts and
removes them in `finally`. It does not alter existing users or their records.

To rerun against a test project, provide `ROWE_TEST_SUPABASE_URL`,
`ROWE_TEST_PUBLISHABLE_KEY`, and `ROWE_TEST_SERVICE_KEY` in the environment,
then run `npm run test:supabase`. The service key is used only to create and
remove the temporary accounts; all Rowe data calls use a normal signed-in
session. Never commit these values. Run `npm run test:sql` for the disposable
local policy/function checks.

Network requests have a 20-second timeout. Raw database/schema errors are
translated into actionable messages. An account-loading failure offers a retry
instead of pretending that an existing user needs to repeat onboarding.
Supplementary token-savings data cannot block profile loading.

Profile setup now asks only for an optional display name and optional response
style. It no longer requests roles, company, industry, or work-history details.
Timezone is derived automatically. Existing legacy columns are retained for
compatibility; no existing user data was deleted during this cleanup.

## App-bar updates

The installed macOS and Windows apps check GitHub Releases after startup and
every six hours. The app-bar control and system-tray menu also check on demand and shows availability,
download progress, retry options, and a restart action for automatic installs.
Development builds do not contact the update feed.

Windows uses the NSIS updater. Properly Developer ID-signed macOS builds support
background downloads and installation on quit/restart. Current ad-hoc macOS
builds deliberately offer a direct installer download instead of an installation
that would fail signature validation. Update checks never require a GitHub token.

The release workflow publishes NSIS installers, Mac DMG and ZIP files,
blockmaps, and `latest*.yml`. Mac builds retain separate architecture manifests
until `merge-update-metadata.mjs` verifies and combines them; both Intel and
Apple silicon stay in the feed. An incomplete or mismatched release is rejected.

No release tag is required for local builds. To publish a new version after
review, push its `vX.Y.Z` tag so the release workflow builds and publishes the
complete feed. Existing apps without the updater need a one-time manual install.

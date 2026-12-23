# CallingAgent OVH migration — isolated candidate only

Status: this branch adds a guarded migration smoke-test mode. It does not change the
production configuration, deploy an application, switch DNS, migrate a database or
send a phone call, SMS, email, AI request or payment. Do not merge or deploy to
production before the migration owner reviews the checklist.

## Verified source (2026-12-23 UTC)

- Live Render service `callingagent` (Oregon, starter, 1 instance) and GitHub
  `main` were at commit `af439eb44faa3a158ba9c4e12f680d52b31f841b` on Dec 8.
- Render build:
  `pnpm install --frozen-lockfile && BASE_PATH=/ pnpm --filter @workspace/call-center run build && pnpm --filter @workspace/api-server run build`.
  Start: `node artifacts/api-server/dist/index.mjs`, from repository root.
  Build requires `PORT` and `BASE_PATH=/`; runtime requires `PORT` and
  `DATABASE_URL`. Build mutates the temporary checked-out Twilio file via
  `scripts/apply-phone-rec-bridge.mjs`; do not run this in a shared live checkout.
  Node 22/pnpm 10 are used in the existing CI; API bridge CI also uses Node 24.
  Build on Linux amd64 (lockfile overrides omit other platforms). Preserve pnpm
  workspace packaging and the bundled worker/static frontend paths. Install
  ffmpeg in runtime if using the OpenAI integration audio conversion path.
- Express 5, React/Vite SPA, Drizzle/pg, cookie sessions in PostgreSQL, server
  bundle plus `artifacts/call-center/dist/public`. `GET /api/healthz` is
  liveness only; `GET /api/public-plans` hits the database.
- Render Postgres `callingagent-db`: 18.7, 45 public tables, 26 public
  sequences, 11,794,111 database bytes at audit time; plpgsql only. Use
  PostgreSQL 18 and compare fresh source/target schema, extensions, row counts,
  sequences and integrity fingerprints during the actual cutover. No data rows
  were retrieved in this audit.
- No persistent disk is attached to the Render web service. Recordings appear
  to be carrier-hosted URLs/IDs accessed through proxy routes, not a new local
  storage dependency. Confirm missing older recordings and retained links
  against operator-controlled test evidence before decommissioning.

## Isolated smoke test (do not load production secrets/data)

1. On a private OVH rehearsal network, create a **new synthetic database**
   container with DNS alias `callingagent-stage-db`, database and role
   `callingagent_stage`. Internal Docker network only, DB unpublished, app
   reachable from localhost/private tunnel only. Deny external egress from the
   app and any test worker; verify no production routing or volume mounts.
   Create a random stage-only DB password and separate random admin password.
   Do not copy production environment, database, providers, or credentials into
   the running rehearsal app. Do not expose staging publicly.
2. Build on a separate checkout with the exact locked install/build above
   (`PORT=5000 BASE_PATH=/`). Record SHA, lockfile integrity, artifact digests;
   do not run `scripts/post-merge.sh` against production (it invokes schema push).
   Run:
   `node --experimental-strip-types --test .github/scripts/callingagent-migration-stage.test.mjs`.
   The existing sequential-extension PR workflow includes this new test; this
   branch does not trigger a live deploy. Full build is still a required gate.
3. Initialize the **synthetic** database only with the checked-out Drizzle
   schema via `pnpm --filter @workspace/db run push` and review any changes.
   Startup adds additional idempotent schema adjustments; do not push onto
   source or production target indiscriminately. Use a fresh isolated DB, no
   production records. If rehearsal uses a private copy only for integrity
   verification, keep the app stopped and never expose the copy to users.
4. Set only these isolated app inputs (placeholders are intentionally not
   valid provider secrets):
   - `CALLINGAGENT_MIGRATION_MODE=isolated`
   - `DATABASE_URL=postgresql://callingagent_stage:<new-random-password>@callingagent-stage-db:5432/callingagent_stage`
   - `APP_URL=https://callingagent-stage.invalid`
   - `PORT=5000`, `NODE_ENV=production`, `BASE_PATH=/`
   - `ADMIN_USERNAME=callingagent-stage`, `ADMIN_PASSWORD=stage-only-<new-random-long-secret>`
   - `AI_INTEGRATIONS_OPENAI_API_KEY=callingagent-ovh-offline-placeholder`
   - `AI_INTEGRATIONS_OPENAI_BASE_URL=http://127.0.0.1:9/v1`
   - optional `DEFAULT_TIMEZONE=America/Toronto`
   All other provider or billing feature settings absent.
5. Start the candidate with the same real API entrypoint as production. Verify
   `GET /` shows the real built SPA, its assets load, `GET /api/healthz` is
   200 and `GET /api/public-plans` is 200 and checkout is disabled, and
   `GET /api/auth/user` is anonymous before synthetic login. Synthetic login,
   session lookup and logout may be tested only on this synthetic database;
   secure cookies require a trusted private HTTPS tunnel, or a local test token
   via a safe test harness. No real account credentials.
   Confirm `POST /api/twilio/voice`, `POST /api/telnyx/voice`,
   `POST /api/billing/stripe-webhook`, `POST /api/campaigns/1/start`,
   `GET /api/billing/readiness` and `GET /api/phone-rec/status` return 403
   **only in isolated mode**. Confirm no network egress and no provider polling;
   monitor at least 6 minutes to span the 5-minute reminder/watch periods.
   This stage intentionally blocks provider routes and all private dashboard
   operations except login/logout. It is not a certification of the live call,
   payment or private dashboard workflows.
6. The source-only guard rejects non-stage DB target names, non-stage origin,
   real provider/billing variables and non-placeholder AI credentials before
   normal startup. It blocks API requests before parsers/auth/route handlers and
   suppresses startup notification/prompt writes, Telnyx repair/recovery,
   automatic campaign scheduler, reminder/watch/cutoff workers and TTS warmup.
   Schema writes still occur intentionally on the synthetic DB. The network
   isolation and no real credentials requirements remain mandatory. Never just
   run unmodified main against a restored live DB alongside Render.

## Live callback and security gates (review offline first)

Keep canonical HTTPS `https://callingagent.ca` (and current www behavior)
stable. Preserve path, query-string, raw request body, content type, forwarding
behavior and signature headers; do not use a blanket 301/302 for provider POSTs.

| Dependency | Verified source paths / requirements |
| -- | -- |
| Twilio | `/api/twilio/voice`, `/status`, `/sms`, `/recording`, `/ivr-gather`, `/ai-gather`, `/ai-continue`, `/name-recorded`, `/name-screen`, `/screen`, `/screen-accept`, `/screen-fallback`, `/tts/:id` (GET), and campaign voice/status/recording callbacks. Phone provisioning and campaign helpers currently derive URLs from REPLIT env or request protocol/host; campaign scheduler's public origin omits APP_URL. Behind TLS reverse proxy this can generate HTTP URLs or leave scheduling inert. Do not silently activate previously dormant campaigns. Inventory callback origins, review any canonical-origin fix and test before the move. |
| Telnyx | `POST /api/telnyx/voice`, `POST /api/telnyx/sms`; verify original raw bytes (JSON parser captures `rawBody`), Ed25519 signature and timestamp headers; voice validates 300s clock window. Maintain NTP. Carrier messaging profile, call-control connection, CPS guard, recovery settings and durable data are required. `TELNYX_RECOVER_*` are one-time operator recovery inputs that can change carrier assignments on startup; do not blindly carry them into a new runtime. Review historical completion privately. |
| Stripe | `POST /api/billing/stripe-webhook` verifies raw body and Stripe signature, with DB atomic event handling. Preserve webhook signing secret for unchanged endpoint and current disabled/approved launch flags. Existing return URLs hardcode callingagent.ca. Do not invoke checkout or any live payment; no paid provider action is needed for dry-run. |
| Phone Rec clients | `GET /api/phone-rec/status`, `POST/DELETE /api/phone-rec/rules`, integration key authorization and build-time bridge patch. Preserve canonical endpoint; inventory app versions hardcoded to Render URL privately. |
| Recording links | `GET /api/email-recordings/:id` seven-day HMAC links; dedicated recording secret preferred, existing Telnyx API key/Twilio auth token fallback. Keep HMAC effective key continuity through the move, no secrets in console/logs. TTS cache/audio ephemeral, active conversations and call state may be in memory. |
| Sessions | DB-backed `sid` cookie with secure/HttpOnly/SameSite=Lax, path /, seven-day TTL; copy sessions in the consistent final DB and preserve domain. |
| Scheduler | One runtime only: campaigns (60 sec), watch/reminders (5 min), incoming AI cutoff (10 sec when enabled), startup notification settings/prompt updates, provider order recovery and TTS warmup. Never run two writers/workers against either same or divergent live datasets. |
| External services | Existing env-name inventory includes Twilio, Telnyx, ElevenLabs, AI/OpenAI integration, SMTP, Stripe, Phone Rec, admin and session config. Copy approved production secrets via secure direct provider-to-server method; never fetch or print values as part of audit. Confirm SMTP outbound egress, externally hosted recordings, AI endpoint reachability, payment launch settings, and Telnyx webhook registration privately; preserve data in transit and encrypted-at-rest backups. |

**Existing security finding:** static inspection of the public Twilio callback router,
its middleware mounts and helper routes did not find Twilio request-signature
validation. Telnyx and Stripe explicitly validate signatures. Before changing the
public origin, separately review the Twilio callback authentication and proxy URL
construction with an owner-approved fix. Do not enable a new signature policy on
live until canonical upstream URL/forwarded host/protocol and provider token scope
are verified. Check that all actual provider routes preserve expected behavior.

Fixtures must be synthetic and offline on a separate test instance, with carrier
and provider methods mocked, no routes to production. For Twilio, construct a
synthetic form-encoded event using a fake CallSid/From/To and fake token;
generate X-Twilio-Signature for the exact canonical HTTPS URL and query with the
SDK, assert valid canonical fixture, reject wrong signature/token, URL/host/
scheme tampering and absent signature after the security fix; also assert
expected TwiML, callback paths and URL-encoded forwarding. Do not send these
fixtures to live. For Telnyx generate ephemeral Ed25519 test keys and sign
timestamp + "|" + untouched raw bytes; verify invalid signature/stale time.
For Stripe compute HMAC with synthetic secret/body and test duplicates; run
existing stripe-event-postgres integration tests on a disposable DB. For Phone
Rec use dummy integration key, synthetic rule data, and check build bundle
contains the intended bridge. Existing tests and stage guards are not a proof
of actual carrier events; schedule one approved test transaction/call after final
production verification, not during rehearsal.

## Database and cutover

1. Verify direct server access, free disk/memory/CPU, private network, firewall,
   backup encryption, OVH PostgreSQL 18, TLS/proxy, and dependency inventory.
   Do not use an unencrypted public DB port or stage provider secrets.
2. Rehearse a private, non-running restore using `pg_dump --format=custom
   --no-owner --no-privileges`, `pg_restore --exit-on-error` to a new dedicated
   PostgreSQL 18 target database and least-privileged app role. Secure transport
   and permission 0600 for backup. Validate total schema, row counts (not
   private row values), sequences, constraints, integrity and SHA-256 archive
   fingerprints. No live app touches rehearsal restore.
3. Confirm actual callbacks/routes and current DNS records via the provider
   dashboard, without exposing credentials. Plan maintenance window away from
   active calls/campaigns/appointments and with rollback. Confirm both workers
   and writes can be paused. Do not assume a recent quiet HTTP window means
   no DB/background dependency.
4. Drain live calls/campaigns and pause legacy writers under explicit cutover
   authority. Capture fresh final dump and restore/verify entirely before new
   runtime activation. Ensure old writers stay stopped (including schedulers).
   Reconstruct production environment securely; preserve canonical APP_URL,
   existing credentials/flags/signing continuity, DB roles and data. Audit
   TELNYX_RECOVER_* and scheduler configuration separately. Remove migration-only
   flag and fake stage configuration on production. Keep production container
   private until readiness verified; one runtime only. Do not allow production
   STARTUP polling unless approved cutover is ready.
5. Verify health, public plans, authorized login, session continuity, signed media,
   actual callback fixtures and protected routes before routing. Switch DNS or
   trusted ingress to the new OVH origin (including www redirect), preserve
   valid provider URLs. For old Render-host client callbacks, retain compatibility
   until inventory and observation proves they no longer hit it. A relay must
   preserve verb/body/query/signature headers and the original signed origin;
   especially avoid proxy normalization for signatures. Do not redirect POSTs.
6. Observe target logs and source traffic; check call/booking/notification/
   billing behavior only with approved synthetic/operator tests. Rollback
   requires stopping OVH before restoring old writer, and reconciling any
   post-switch DB writes/events; blindly pointing DNS back after writes risks
   data loss or duplicate billing. Preserve old DB/archive and Render route
   until a user-approved quiet/retirement period. No automatic suspension or
   deletion.

Result: the candidate guard source tests passed locally without provider calls.
Full bundled build, private OVH smoke test, restore and production verification
remain gates, not claimed successes. No production service, database or DNS
was changed when preparing this branch.

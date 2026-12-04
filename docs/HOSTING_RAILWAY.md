# Hosting on Railway

**Status (2026-12-04):** Deployed to a test project, for **fictional data only**. Railway project `inventor`, environment `production`. The 8 Prisma migrations were applied after human approval. The server passes Railway's health check at `https://sync-server-production-e7dfcc81.up.railway.app/health`. **Still to do before real data:** secrets, backups or point-in-time recovery, and the data-location review (see Open gaps). The hosting decision is recorded in [business decisions](BUSINESS_DECISIONS.md) §7 (D5).

## What runs where

| Part | Where |
| --- | --- |
| Sync server and owner web app (`src/server/start.ts`, served at `/owner/`) | Railway service `sync-server`, built from `main` |
| Central PostgreSQL | Railway database `postgres` (PostgreSQL 18), same project, private network only |
| Billing counters | The shop's Windows laptops (unchanged). They sync to `https://<domain>` over HTTPS. |

The infrastructure is described in [`.railway/railway.ts`](../.railway/railway.ts). This is Railway's infrastructure as code: Railway has no YAML format, and the older `railway.toml` / `railway.json` cannot be used for new services. Region: `asia-southeast1-eqsg3a` (Singapore), the closest Railway region to Pune.

Railway deploys `sync-server` from `main` on every push. A change merged to `main` reaches the server without a separate step.

## Server settings

Set by `.railway/railway.ts`: `DATABASE_URL` (from the database), `SYNC_HOST=::`, `TRUST_PROXY=1`, `BILLING_MODE` (`live` on production, `test` on staging and any other environment), `ENABLE_AI_FEATURES=true` (turned on 2026-12-04; set it in `.railway/railway.ts`, not the dashboard, or the next apply reverts it). Railway also provides:

- `PORT`, used when `SYNC_PORT` is not set.
- `RAILWAY_PUBLIC_DOMAIN`, used for links in owner alert emails, and shown on the owner app's Counters page as the address counters connect to (`https://<domain>`). `OWNER_APP_URL`, if set, takes precedence for both.

Secrets are set in Railway and never written to the repository. Set them with `railway variables --service sync-server --set "NAME=value"` (each change redeploys) or in the dashboard:

| Variable | Needed for |
| --- | --- |
| `OWNER_TOTP_KEY` | Owner setup and sign-in. Generate it once (`openssl rand -base64 32`) and keep a copy somewhere safe. Without it the owner must set up again. |
| `BREVOAPIKEY`, `BREVO_SENDER_EMAIL` | Customer bill emails and owner alerts |
| `OWNER_ALERT_EMAIL` | Owner alerts |
| `OPENROUTER_API_KEY` (or `ANTHROPIC_API_KEY`) | Owner assistant (needs `ENABLE_AI_FEATURES=true`) |
| `SARVAM_API_KEY` | Owner voice input and read-aloud (on whenever the key is set) |

**Billing mode.** Production bills live: no test wording anywhere, and the owner's reports show only real bills. Staging stays in test mode, so the staging check keeps working. Bills are titled "Bill" until the accountant signs off a sample; then add `TAX_INVOICES: ctx.isEnvironment("production") ? "1" : "0"` to `.railway/railway.ts` and apply it. Counters take the change at their next sync. The server refuses to start on any other value of either setting. A counter that still holds test bills cannot connect to production: start it fresh first (uninstall, delete `%APPDATA%\Stockroom Counter`, reinstall).

`TRUST_PROXY=1` makes the server believe Railway's `X-Forwarded-Proto` and `X-Real-IP` headers. Set it only where the server is reachable solely through Railway's edge, never on a server exposed directly.

## Finding versions (for support)

- **Owner website:** the bottom of every page reads "Owner website version 0.1.2, build 1a2b3c4". The number is `version` in `package.json`; the build is the Git commit Railway deployed (`RAILWAY_GIT_COMMIT_SHA`). The sign-in page shows the same.
- **Server:** the startup log has `server.version` with the same version and commit.
- **Counters:** the owner's Counters page has an App version column. Each counter reports its version on every sync, so it changes when a laptop is upgraded. A counter on 0.1.1 or older never reports it after connecting, so it shows its version from when it connected.

## Running the Railway CLI on Windows

`railway config plan` and `railway config apply` fail on Windows with "requires Railway CLI 5.42.1 or newer", even on a newer CLI. The SDK tries to run `railway --version`, which does not work with npm's Windows `railway` shim. Point it at the real executable first (PowerShell):

```powershell
$env:_ = "$env:APPDATA\npm\node_modules\@railway\cli\bin\railway.exe"; railway config plan
```

## First deployment (as done on 2026-12-04)

Every step that creates resources, applies migrations or opens the database needs explicit human approval.

1. `railway login`, then `railway init --name inventor` (a new, empty project). `.railway/railway.ts` manages the whole project: applied to a project with other services, it would delete them.
2. `railway config plan`, then review it.
3. `railway config apply --yes`. **Railway created the database in US West despite the region setting.** Run `railway config plan` again: it shows a move to `asia-southeast1-eqsg3a`, marked destructive. While the database is still empty, apply it with `railway config apply --yes --confirm-destructive`. Afterwards the plan shows one leftover change (`restartPolicyType null → ON_FAILURE`), which is harmless.
4. The first deploy stops with `startup.schema_missing`. That is expected: the server refuses to run on an empty database.
5. **Migrations, by hand, after human review** (never automatically on deploy). The database has no public address, so:
   1. Open a temporary one: `railway tcp-proxy create --service postgres --port 5432`.
   2. Build the URL from `RAILWAY_TCP_PROXY_DOMAIN`, `RAILWAY_TCP_PROXY_PORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE`, through `railway run --service postgres -- …`, with `?sslmode=require`. `DATABASE_PUBLIC_URL` is not filled in for databases created this way.
   3. Run `npx prisma migrate deploy`, then `npx prisma migrate status`.
   4. **Delete the proxy straight away:** `railway tcp-proxy delete <id> --service postgres --yes`.
6. `railway redeploy --service sync-server --yes`, then check that the health check succeeds.
7. `railway domain --service sync-server --port 8080`. Then check from outside:
   - `/health` answers `{"ok":true}`.
   - Plain HTTP redirects to HTTPS.
   - `/api/owner/*` without a session answers 401.
   - `/sync/v1/operations` without device credentials answers 401.
8. Set the secrets above.
9. Open `https://<domain>/owner/setup` with a setup link made by `npm run owner:setup-link` against the same database.
10. Counters connect with `https://<domain>` as the server address.

## Backups and point-in-time recovery

Railway has two features (both off as of 2026-12-04):

- **Volume backups:** daily, weekly or monthly snapshots, set in the dashboard (`postgres` → Backups).
- **Point-in-time recovery:** `railway postgres pitr enable --service postgres`. Postgres continuously archives its write-ahead log (every commit) to a Railway storage bucket that Railway creates. About 4 weeks of restore window.
  - Restores go into a **new** service (`railway postgres pitr restore --service postgres --at <time>`); switching the server over is manual.
  - Cost: bucket storage at $0.015 per GB-month plus $0.05 per GB of upload egress, on compressed data. That should be small at this shop's volume, but Railway gives no estimate.
  - The restore window starts at the first base backup after enabling, not retroactively.
  - Railway publishes no numeric recovery-point figure for Postgres. Archiving on every commit should meet the owner's 15-minute cloud RPO (NFR-04), but that is not proven until a restore drill.

Source: [Railway point-in-time recovery](https://docs.railway.com/volumes/point-in-time-recovery), read 2026-12-04.

## Open gaps before real data

- **Recovery:** enable point-in-time recovery (owner decision, small running cost) and run one restore drill, which proves the 15-minute RPO. The alternative is an owner decision to accept daily backups.
- **No India region:** data is stored in Singapore. The earlier plan asked for an India region. Confirm with the DPDP/legal review (D5, D6).
- **One replica only:** rate limits for connection codes and bill emails are kept in memory.
- **Bill emails and alerts** stay off until `BREVO_SENDER_EMAIL` and `OWNER_ALERT_EMAIL` are set.
- **AI data terms:** the assistant goes through OpenRouter. The business decisions require providers that neither keep nor train on the data. Check the OpenRouter account's privacy settings (no training; zero data retention) before real shop data.
- **Human security review** of the proxy trust change (`TRUST_PROXY`) is still required.

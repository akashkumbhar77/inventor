# Hosting on Railway

**Status:** Configuration written 2026-12-04; nothing has been deployed, and no migration has been applied. The hosting decision is recorded in [business decisions](BUSINESS_DECISIONS.md) §7 (D5). Read the open gaps below before putting real shop data on it.

## What runs where

| Part | Where |
| --- | --- |
| Sync server and owner web app (`src/server/start.ts`, served at `/owner/`) | Railway service `sync-server`, built from `main` |
| Central PostgreSQL | Railway database `postgres` (PostgreSQL 18), same project |
| Billing counters | The shop's Windows laptops (unchanged). They sync to the Railway address over HTTPS. |

The infrastructure is described in [`.railway/railway.ts`](../.railway/railway.ts) (Railway's infrastructure as code; Railway has no YAML format, and the older `railway.toml` / `railway.json` cannot be used for new services). Region: `asia-southeast1-eqsg3a` (Singapore), the closest Railway region to Pune.

## Server settings

Set by `.railway/railway.ts`: `DATABASE_URL` (from the database), `SYNC_HOST=::`, `TRUST_PROXY=1`, `ENABLE_AI_FEATURES=false`. Railway also provides `PORT` (used when `SYNC_PORT` is not set) and `RAILWAY_PUBLIC_DOMAIN` (used for links in owner alert emails unless `OWNER_APP_URL` is set).

Secrets, set in Railway and never written to the repository (`railway variables --set NAME=value --service sync-server`, or the dashboard):

| Variable | Needed for |
| --- | --- |
| `OWNER_TOTP_KEY` | Owner sign-in. Generate once (`openssl rand -base64 32`) and keep a copy somewhere safe: without it the owner must set up again. |
| `BREVOAPIKEY`, `BREVO_SENDER_EMAIL` | Customer bill emails and owner alerts |
| `OWNER_ALERT_EMAIL` | Owner alerts |
| `ANTHROPIC_API_KEY`, `SARVAM_API_KEY` | Only if the owner approves AI features (then also `ENABLE_AI_FEATURES=true`) |

`TRUST_PROXY=1` makes the server believe Railway's `X-Forwarded-Proto` and `X-Real-IP` headers. Set it only where the server is reachable solely through Railway's edge, never on a server exposed directly.

## First deployment (needs explicit human approval)

1. `railway login`, then `railway link` to the project (or let `railway config apply` create it).
2. `railway config plan`: review every change.
3. Set the secrets above.
4. `railway config apply`.
5. Generate a public domain for `sync-server` in the dashboard (Settings → Networking).
6. **Migrations, by hand, after human review** (never automatically on deploy): from a shell with the database's public URL, `DATABASE_URL=<DATABASE_PUBLIC_URL> npx prisma migrate deploy`. The server refuses to start until the schema exists (`startup.schema_missing`).
7. Check `https://<domain>/health` answers `{"ok":true}`, then open `https://<domain>/owner/setup` with a setup link made by `npm run owner:setup-link` run against the same database.
8. Turn on database backups in the dashboard (`postgres` → Backups); `.railway/railway.ts` cannot set them for a database.
9. Counters connect with `https://<domain>` as the server address.

## Open gaps before real data

- **Recovery target not met:** Railway's database backups are daily (kept 6 days), weekly or monthly, with no point-in-time recovery. The owner's target is a cloud RPO of 15 minutes or less (NFR-04). Options: a managed PostgreSQL with point-in-time recovery used from Railway, or frequent encrypted dumps to storage, or an owner decision to accept the daily RPO. Decide before the pilot.
- **No India region:** data is stored in Singapore. The earlier plan asked for an India region; confirm with the DPDP/legal review (D5, D6).
- **One replica only:** rate limits for connection codes and bill emails are kept in memory.
- **Not yet verified on Railway:** the build (Railpack, Node 24, `npm ci` then `npm run owner:build`), the start command (`npm run sync:server`, which uses `tsx` from the dev dependencies), the `preserve()` secret entries, and the health check. Run `railway config plan` and a first deploy to a test environment with fictional data.

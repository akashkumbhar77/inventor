import pg from 'pg';
import { createEmailAlerts, msUntilNextSummary, type Alerts } from './alerts.js';
import { createBillEmailSender } from './bill-email.js';
import { billingModeFromEnv } from './billing.js';
import { trustProxyFromEnv } from './proxy.js';
import { createPostgresDatabase } from './postgres.js';
import { parseTotpKey } from './totp.js';
import { resolveProvider } from '../demo/assistant.js';
import { resolveSpeech } from '../demo/speech.js';
import { createJsonLogger, createSyncServer } from './server.js';

const logger = createJsonLogger();
process.on('unhandledRejection', reason => logger.error('process.unhandled_rejection', reason instanceof Error ? reason : new Error(String(reason))));
process.on('uncaughtException', error => {
  logger.fatal?.('process.uncaught_exception', error);
  process.exit(1);
});

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  logger.fatal?.('startup.config_missing', { missing: 'DATABASE_URL' });
  process.exit(1);
}
// Hosts such as Railway set PORT; SYNC_PORT still wins when both are set.
const port = Number(process.env.SYNC_PORT ?? process.env.PORT ?? 3100);
const host = process.env.SYNC_HOST ?? '127.0.0.1';
const trustProxy = trustProxyFromEnv(process.env.TRUST_PROXY);
const billing = billingModeFromEnv(process.env);
// Links in owner alert emails. On Railway the public domain is provided; locally the owner app is on this computer.
const ownerAppUrl = process.env.OWNER_APP_URL
  ?? (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}/owner/` : `http://127.0.0.1:${port}/owner/`);
// The address counters connect to, shown in the owner app. Null on a shop-network server: it lists its own addresses instead.
const publicUrl = process.env.OWNER_APP_URL ? new URL(process.env.OWNER_APP_URL).origin
  : process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null;
const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 5000, application_name: 'stockroom-sync' });

try {
  // shortcut: checks one table from the first and the newest migration; add the newest table here with each migration.
  const { rows } = await pool.query<{ first: string | null; newest: string | null }>("SELECT to_regclass('sync_operation') AS first, to_regclass('merge_decision') AS newest");
  if (rows[0]?.first === null || rows[0]?.newest === null) {
    logger.fatal?.('startup.schema_missing', { hint: 'Apply the reviewed migration: npx prisma migrate deploy' });
    process.exit(1);
  }
} catch (error) {
  // Log the host and database only: the URL can contain a password.
  const { hostname, port: dbPort, pathname } = new URL(databaseUrl);
  logger.fatal?.('startup.database_unreachable', error, { host: hostname, port: dbPort, database: pathname.slice(1) });
  process.exit(1);
}

const db = createPostgresDatabase(pool, logger);
// Owner alerts by email (D2). Without these settings the server still syncs, and says so in the log.
const alertSettings = { BREVOAPIKEY: process.env.BREVOAPIKEY, BREVO_SENDER_EMAIL: process.env.BREVO_SENDER_EMAIL, OWNER_ALERT_EMAIL: process.env.OWNER_ALERT_EMAIL };
const missingAlertSettings = Object.entries(alertSettings).filter(([, value]) => !value).map(([name]) => name);
let alerts: Alerts | undefined;
let summaryTimer: NodeJS.Timeout | undefined;
if (missingAlertSettings.length > 0) {
  logger.warn('alerts.disabled', { missing: missingAlertSettings });
} else {
  alerts = createEmailAlerts({
    email: { apiKey: alertSettings.BREVOAPIKEY!, senderEmail: alertSettings.BREVO_SENDER_EMAIL!, senderName: 'Stockroom sync' },
    ownerEmail: alertSettings.OWNER_ALERT_EMAIL!, db, logger, ownerAppUrl,
  });
  // shortcut: the 09:00 India-time summary is skipped if the server is down at 09:00; a missed day is caught by the next one.
  const scheduleSummary = () => {
    summaryTimer = setTimeout(() => {
      void alerts!.dailySummary().catch(error => logger.error('alert.summary_failed', error)).finally(scheduleSummary);
    }, msUntilNextSummary(new Date()));
  };
  scheduleSummary();
  logger.log('alerts.enabled', { channel: 'email', dailySummaryAt: '09:00 IST' });
}
// Owner sign-in (D8): the authenticator secrets are encrypted with this key, so an owner account without it is unusable.
const ownerKey = parseTotpKey(process.env.OWNER_TOTP_KEY);
if (!ownerKey) {
  const { rows } = await pool.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM owner_account');
  if (rows[0]!.n > 0) {
    logger.fatal?.('startup.owner_key_missing', { hint: 'Set OWNER_TOTP_KEY to the key used when the owner account was set up' });
    process.exit(1);
  }
  logger.warn('owner.disabled', { missing: ['OWNER_TOTP_KEY'], hint: 'Generate one with: openssl rand -base64 32' });
}
// Assistant and voice in the owner app (approved for real shop data 2026-11-30). Without keys they answer "not set up".
const assistantProvider = resolveProvider();
const speech = resolveSpeech();
logger.log('owner.ai_setup', { assistant: assistantProvider?.name ?? null, voice: speech !== null });
// Customer bill emails for counters (moved off the counters, 2026-12-04): the Brevo key lives only here.
const billEmail = alertSettings.BREVOAPIKEY && alertSettings.BREVO_SENDER_EMAIL
  ? createBillEmailSender({ email: { apiKey: alertSettings.BREVOAPIKEY, senderEmail: alertSettings.BREVO_SENDER_EMAIL } })
  : null;
logger.log('bill_email.setup', { enabled: billEmail !== null });
const application = await createSyncServer({ db, logger, alerts, ownerKey, assistantProvider, speech, billEmail, trustProxy, publicUrl, billing });
logger.log('billing.mode', { live: billing.live, taxInvoice: billing.taxInvoice });
logger.log('server.version', { version: process.env.npm_package_version ?? null, commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null });
if (trustProxy) logger.log('proxy.trusted', { headers: ['x-forwarded-proto', 'x-real-ip'] });
await application.listen(port, host);
logger.log('startup.listening', { url: await application.getUrl() });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.log('shutdown.started', { signal });
    clearTimeout(summaryTimer);
    void application.close().then(() => alerts?.settled()).then(() => pool.end()).then(() => {
      logger.log('shutdown.complete');
      process.exit(0);
    }, error => {
      logger.error('shutdown.failed', error);
      process.exit(1);
    });
  });
}

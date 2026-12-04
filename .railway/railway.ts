// Railway infrastructure for the central sync server and owner web app (hosting decision D5, 2026-12-04).
// Preview with `railway config plan`; apply with `railway config apply` only after a human has reviewed the plan.
// The counters (Electron) are not deployed here: they run on the shop's Windows laptops.
import { defineRailway, github, postgres, preserve, project, service } from "railway/iac";

// Railway has no India region; Singapore is the closest to Pune. Data residency is still to be confirmed (D5, D6).
const REGION = "asia-southeast1-eqsg3a";

export default defineRailway(ctx => {
  const db = postgres("postgres", { region: REGION });

  const sync = service("sync-server", {
    source: github("akashkumbhar77/inventor", { branch: "main" }),
    // npm ci (Railpack's install step) also brings in the dev tools the server runs with (tsx).
    build: "npm run owner:build",
    start: "npm run sync:server",
    // No preDeploy migration on purpose: Prisma migrations are applied by hand after human review (AGENTS.md).
    healthcheck: "/health",
    healthcheckTimeout: 120,
    // One replica: enrolment-code and bill-email rate limits are kept in memory and would split across replicas.
    replicas: { [REGION]: 1 },
    deploy: { restartPolicyType: "ON_FAILURE", restartPolicyMaxRetries: 5 },
    env: {
      DATABASE_URL: db.env.DATABASE_URL,
      // Listen on all interfaces (IPv4 and IPv6) on Railway's PORT; TLS ends at Railway's edge.
      SYNC_HOST: "::",
      TRUST_PROXY: "1",
      // Production bills live (no test wording; reports show only real bills); every other environment, such as staging,
      // stays in test mode (decided 2026-12-04). Tax invoices: add TAX_INVOICES "1" here, production only, after the
      // accountant signs off a sample bill.
      BILLING_MODE: ctx.isEnvironment("production") ? "live" : "test",
      // Owner assistant turned on by the requester on 2026-12-04 (BUSINESS_DECISIONS §7). "false" turns it off again.
      ENABLE_AI_FEATURES: "true",
      // Secrets are set in Railway (dashboard or `railway variables`), never in this file. preserve() keeps their values.
      OWNER_TOTP_KEY: preserve(),
      BREVOAPIKEY: preserve(),
      BREVO_SENDER_EMAIL: preserve(),
      OWNER_ALERT_EMAIL: preserve(),
      // Owner assistant (only used when ENABLE_AI_FEATURES is "true") and voice (Sarvam; on whenever its key is set).
      OPENROUTER_API_KEY: preserve(),
      SARVAM_API_KEY: preserve(),
    },
  });

  return project("inventor", { resources: [sync, db] });
});

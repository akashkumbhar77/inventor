import type { LoggerService } from '@nestjs/common';
import { sendEmail, type EmailConfig } from '../counter/email.js';
import { listOpenIssues, type SqlRunner } from './sync.js';

/** What the owner needs to know when a counter stops syncing. Identifiers only: never customer details or payloads. */
export interface PausedAlert {
  issueId: string;
  deviceId: string;
  branchId: string;
  sequence: number | null;
  cause: string;
  detail: string;
  requestId: string;
}

export interface Alerts {
  /** Sends at once, in the background; a failure is logged and never affects the push. */
  paused(alert: PausedAlert): void;
  dailySummary(): Promise<void>;
  /** Waits for alerts still being sent (shutdown and tests). */
  settled(): Promise<void>;
}

const resolveHint = (issueId: string) => `npm run sync:resolve -- ${issueId} --by "<your name>" --reason "<what was wrong and what you did>"`;

/**
 * Owner alerts by email (D2: the owner is alerted and may resolve every sync issue): one email when a counter pauses,
 * and a daily summary while any issue is open. The owner's address comes from server settings and is never logged.
 */
export function createEmailAlerts(options: { email: EmailConfig; ownerEmail: string; db: SqlRunner; logger: LoggerService; fetch?: typeof fetch }): Alerts {
  const { logger } = options;
  const inFlight = new Set<Promise<void>>();
  const send = (kind: string, subject: string, text: string, fields: Record<string, unknown>): Promise<void> => {
    const sending = sendEmail(options.email, { to: options.ownerEmail, subject, text }, options.fetch)
      .then(() => logger.log('alert.sent', { kind, ...fields }), error => logger.error('alert.failed', error, { kind, ...fields }))
      .finally(() => inFlight.delete(sending));
    inFlight.add(sending);
    return sending;
  };

  return {
    paused(alert) {
      void send('paused', `Sync paused: counter ${alert.deviceId} (${alert.branchId})`, [
        `Counter ${alert.deviceId} at ${alert.branchId} has stopped sending changes to the server.`,
        'Billing continues: new bills are saved on the counter and will be sent once this is resolved.',
        '',
        `Reason: ${alert.cause} – ${alert.detail}`,
        `Change number on the counter: ${alert.sequence ?? 'unknown'}`,
        `Issue: ${alert.issueId}`,
        `Server log reference: ${alert.requestId}`,
        '',
        'When the cause is fixed, resume the counter on the server with:',
        `  ${resolveHint(alert.issueId)}`,
        'then press Sync now on the counter.',
      ].join('\n'), { issueId: alert.issueId, deviceId: alert.deviceId, requestId: alert.requestId });
    },

    async dailySummary() {
      const issues = await listOpenIssues(options.db);
      if (issues.length === 0) {
        logger.log('alert.summary_skipped', { reason: 'no_open_issues' });
        return;
      }
      const paused = issues.filter(issue => issue.kind === 'integrity');
      const lines = issues.map(issue => `- ${issue.kind === 'integrity' ? 'PAUSED ' : 'flagged'} ${issue.deviceId} change ${issue.sequence ?? '?'}: ${issue.cause} – ${issue.detail}\n  Issue ${issue.id}, since ${issue.createdAt.toISOString()}`);
      await send('daily_summary', `Sync: ${issues.length} open issue${issues.length === 1 ? '' : 's'}${paused.length ? `, ${paused.length} counter${paused.length === 1 ? '' : 's'} paused` : ''}`, [
        `${issues.length} sync issue${issues.length === 1 ? ' is' : 's are'} waiting for you.`,
        'Paused counters keep billing but send nothing until resolved. Flagged changes were recorded and need a check.',
        '',
        ...lines,
        '',
        'List them on the server with: npm run sync:issues',
        `Resolve one with: ${resolveHint('<issue>')}`,
      ].join('\n'), { open: issues.length, paused: paused.length });
    },

    async settled() {
      await Promise.all(inFlight);
    },
  };
}

/** Milliseconds until the next 09:00 India time (UTC+5:30, no daylight saving). */
export function msUntilNextSummary(now: Date, hourIst = 9): number {
  const istOffsetMs = 330 * 60_000;
  const ist = new Date(now.getTime() + istOffsetMs);
  const next = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), hourIst) - istOffsetMs;
  return next > now.getTime() ? next - now.getTime() : next + 86_400_000 - now.getTime();
}

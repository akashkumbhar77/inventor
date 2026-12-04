import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BadGatewayException, BadRequestException, Body, ConsoleLogger, Controller, Get, Headers, HttpCode, HttpException, HttpStatus, Query, InternalServerErrorException, Module, Post, Req,
  ServiceUnavailableException, UnauthorizedException,
  type INestApplication, type LoggerService,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { resolve } from 'node:path';
import type { AssistantProvider } from '../demo/assistant.js';
import type { Speech } from '../demo/speech.js';
import type { Alerts } from './alerts.js';
import { BillEmailRefused, billEmailSchema, type BillEmailSender } from './bill-email.js';
import { ownerControllers, ownerMiddleware } from './owner-routes.js';
import { requestOrigin } from './proxy.js';
import { TEST_BILLING, type BillingMode } from './billing.js';
import { changesFor } from './staff.js';
import { authenticateDevice, counterVersion, DeviceAuthError, pushOperations, pushSchema, type SyncDatabase } from './sync.js';

type TracedRequest = IncomingMessage & { requestId: string };

/** One JSON object per line on stdout. Secrets and personal data are masked even if a caller passes them by mistake. */
export const createJsonLogger = (): LoggerService => new ConsoleLogger('sync', {
  json: true, flattenParams: true, redact: ['authorization', 'secret', 'customer', 'mobile', 'email', 'pin', 'password', 'totpCode', 'setupToken', 'sessionToken', 'enrolmentCode', 'cookie', 'pinHash'],
});

/** Central sync API, slice 1: counters push their outbox. TLS terminates in front of this service (slice 7). */
export async function createSyncServer(options: {
  db: SyncDatabase; logger?: LoggerService; now?: () => Date; alerts?: Pick<Alerts, 'paused'>;
  /** OWNER_TOTP_KEY; without it owner sign-in and setup answer 503. */
  ownerKey?: Buffer | null;
  /** Built owner web app (npm run owner:build), served at /owner. */
  ownerStaticDir?: string;
  /** The owner app's assistant and voice (step 5b). */
  assistantProvider?: AssistantProvider | null;
  speech?: Speech | null;
  /** Customer bill emails sent for counters through Brevo; without it the route answers 503. */
  billEmail?: BillEmailSender | null;
  /** Reachable only through a TLS-terminating proxy such as Railway's edge (TRUST_PROXY=1). */
  trustProxy?: boolean;
  /** The public address counters connect to (hosted server), shown in the owner app instead of this machine's own addresses. */
  publicUrl?: string | null;
  /** Test (default) or live billing; counters take it on connect and on every sync. */
  billing?: BillingMode;
}): Promise<INestApplication> {
  const billing = options.billing ?? TEST_BILLING;
  const now = options.now ?? (() => new Date());
  const logger = options.logger ?? createJsonLogger();

  /** Reads the device credentials or refuses with a logged reason. */
  function credentials(requestId: string, deviceId: string | undefined, authorization: string | undefined): { deviceId: string; secret: string } {
    const secret = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
    if (!deviceId || !secret) {
      logger.warn('sync.auth_refused', { requestId, deviceId, reason: 'missing_credentials' });
      throw new UnauthorizedException({ code: 'DEVICE_UNAUTHENTICATED', requestId });
    }
    return { deviceId, secret };
  }
  function refused(requestId: string, deviceId: string, error: DeviceAuthError): never {
    logger.warn('sync.auth_refused', { requestId, deviceId, reason: error.message });
    throw new UnauthorizedException({ code: 'DEVICE_UNAUTHENTICATED', requestId });
  }

  /** For the host's health check: the process is up and can reach its database. Says nothing else. */
  @Controller()
  class HealthController {
    @Get('health')
    async health(@Req() request: TracedRequest) {
      try {
        await options.db.query('SELECT 1');
        return { ok: true };
      } catch (error) {
        logger.error('health.database_unreachable', error, { requestId: request.requestId });
        throw new ServiceUnavailableException({ code: 'UNHEALTHY', requestId: request.requestId });
      }
    }
  }

  @Controller('sync/v1')
  class SyncController {
    /** Changes for this counter's branch after its cursor (staff today). Works while the counter's push queue is paused, so revocations still arrive. */
    @Get('changes')
    async changes(@Req() request: TracedRequest, @Headers('x-device-id') deviceHeader: string | undefined, @Headers('authorization') authorization: string | undefined,
      @Headers('x-counter-version') versionHeader: string | undefined,
      @Query('after') afterText: string | undefined, @Query('limit') limitText: string | undefined) {
      const { requestId } = request;
      const { deviceId, secret } = credentials(requestId, deviceHeader, authorization);
      const after = Number(afterText ?? 0);
      const limit = Math.min(Number(limitText ?? 200), 500);
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new BadRequestException({ code: 'SYNC_INVALID', requestId });
      try {
        const device = await authenticateDevice(options.db, deviceId, secret, counterVersion(versionHeader));
        const result = await changesFor(options.db, device.branchId, after, limit);
        if (result.changes.length > 0) logger.log('sync.pulled', { requestId, deviceId, after, count: result.changes.length, hasMore: result.hasMore });
        return result;
      } catch (error) {
        if (error instanceof DeviceAuthError) refused(requestId, deviceId, error);
        logger.error('sync.pull_failed', error, { requestId, deviceId, after });
        throw new InternalServerErrorException({ code: 'SYNC_FAILED', message: 'The server could not send changes.', requestId });
      }
    }

    /** Lets a counter check a connection code before saving it: right server, right device, right branch. */
    @Get('device')
    async device(@Req() request: TracedRequest, @Headers('x-device-id') deviceHeader: string | undefined, @Headers('authorization') authorization: string | undefined,
      @Headers('x-counter-version') versionHeader: string | undefined) {
      const { requestId } = request;
      const { deviceId, secret } = credentials(requestId, deviceHeader, authorization);
      try {
        return { ...await authenticateDevice(options.db, deviceId, secret, counterVersion(versionHeader)), billing };
      } catch (error) {
        if (error instanceof DeviceAuthError) refused(requestId, deviceId, error);
        logger.error('sync.device_check_failed', error, { requestId, deviceId });
        throw new InternalServerErrorException({ code: 'SYNC_FAILED', message: 'The server could not check this device.', requestId });
      }
    }

    @Post('operations')
    @HttpCode(200)
    async push(@Req() request: TracedRequest, @Headers('x-device-id') deviceHeader: string | undefined, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
      const { requestId } = request;
      const { deviceId, secret } = credentials(requestId, deviceHeader, authorization);
      const parsed = pushSchema.safeParse(body);
      if (!parsed.success) {
        logger.warn('sync.request_invalid', { requestId, deviceId, issues: parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.')}: ${issue.message}`) });
        throw new BadRequestException({ code: 'SYNC_INVALID', message: 'Send 1 to 50 operations, each with an operationId.', requestId });
      }
      try {
        return await pushOperations(options.db, { deviceId, secret, operations: parsed.data.operations, now: now(), logger, requestId, alerts: options.alerts });
      } catch (error) {
        if (error instanceof DeviceAuthError) refused(requestId, deviceId, error);
        // Already logged with its stack by pushOperations; the counter gets the ID to quote.
        throw new InternalServerErrorException({ code: 'SYNC_FAILED', message: 'The server could not record this batch. It will be retried.', requestId });
      }
    }

    /** Emails a customer's bill for this counter. Nothing about the customer is stored or logged here. */
    @Post('bill-email')
    @HttpCode(200)
    async billEmail(@Req() request: TracedRequest, @Headers('x-device-id') deviceHeader: string | undefined, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
      const { requestId } = request;
      const { deviceId, secret } = credentials(requestId, deviceHeader, authorization);
      try {
        await authenticateDevice(options.db, deviceId, secret);
      } catch (error) {
        if (error instanceof DeviceAuthError) refused(requestId, deviceId, error);
        logger.error('bill_email.device_check_failed', error, { requestId, deviceId });
        throw new InternalServerErrorException({ code: 'SYNC_FAILED', message: 'The server could not check this counter.', requestId });
      }
      if (!options.billEmail) throw new ServiceUnavailableException({ code: 'EMAIL_NOT_SET_UP', message: 'Email is not set up on the server.', requestId });
      const parsed = billEmailSchema.safeParse(body);
      if (!parsed.success) {
        // Field names only: the values include the customer's address.
        logger.warn('bill_email.invalid', { requestId, deviceId, fields: [...new Set(parsed.error.issues.map(issue => issue.path.join('.')))] });
        throw new BadRequestException({ code: 'EMAIL_INVALID', message: parsed.error.issues.some(issue => issue.path[0] === 'to') ? 'Enter a valid email address' : 'The bill could not be emailed.', requestId });
      }
      try {
        await options.billEmail.send(deviceId, parsed.data);
      } catch (error) {
        if (error instanceof BillEmailRefused) {
          logger.warn('bill_email.refused', { requestId, deviceId, reason: error.code });
          const status = error.code === 'EMAIL_RATE_LIMITED' ? HttpStatus.TOO_MANY_REQUESTS : HttpStatus.BAD_REQUEST;
          throw new HttpException({ code: error.code, message: error.message, requestId }, status);
        }
        // sendEmail's messages carry Brevo's status and reason, never the address or the key.
        logger.warn('bill_email.failed', { requestId, deviceId, reason: (error as Error).message });
        throw new BadGatewayException({ code: 'EMAIL_FAILED', message: (error as Error).message, requestId });
      }
      logger.log('bill_email.sent', { requestId, deviceId });
      return { sent: true };
    }
  }

  @Module({ controllers: [HealthController, SyncController, ...ownerControllers({ db: options.db, logger, now, ownerKey: options.ownerKey ?? null, assistantProvider: options.assistantProvider, speech: options.speech, trustProxy: options.trustProxy, publicUrl: options.publicUrl ?? null, billing })] })
  class SyncModule {}

  const application = await NestFactory.create(SyncModule, { logger, bodyParser: false });
  // Runs before body parsing, so malformed or oversized bodies are logged with their request ID too.
  application.use((request: TracedRequest, response: ServerResponse, next: () => void) => {
    const supplied = request.headers['x-request-id'];
    request.requestId = typeof supplied === 'string' && /^[\w-]{1,64}$/.test(supplied) ? supplied : randomUUID();
    response.setHeader('x-request-id', request.requestId);
    const started = performance.now();
    // 'close' also fires when the counter disconnects mid-request, which 'finish' would miss.
    response.on('close', () => {
      const fields = {
        requestId: request.requestId, method: request.method, path: request.url, status: response.statusCode, completed: response.writableFinished,
        durationMs: Math.round(performance.now() - started), deviceId: request.headers['x-device-id'], remoteAddress: requestOrigin(request, options.trustProxy ?? false).address,
      };
      if (response.statusCode >= 500 || !response.writableFinished) logger.error('http.request', fields);
      else if (response.statusCode >= 400) logger.warn('http.request', fields);
      else logger.log('http.request', fields);
    });
    next();
  });
  application.use(ownerMiddleware({ db: options.db, logger, now, staticDir: options.ownerStaticDir ?? resolve(import.meta.dirname, '../../owner-dist'), trustProxy: options.trustProxy }));
  // 50 sales with many lines can exceed Express's 100 KB default; a bill email carries a PDF of up to 2 MB as base64.
  (application as INestApplication & { useBodyParser(type: 'json', options: { limit: string }): void }).useBodyParser('json', { limit: '3mb' });
  return application;
}

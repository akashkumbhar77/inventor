import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Headers, HttpCode, HttpException, Param, Post, Query, Req, Res, ServiceUnavailableException,
  UnauthorizedException, type LoggerService,
} from '@nestjs/common';
import { z } from 'zod';
import {
  authenticateOwner, BRANCHES, completeSetup, createEnrolmentCode, enrolDevice, EnrolmentError, listCounters, OWNER_LIMITS, OwnerAuthError, OwnerInputError,
  reconcileReplacement, revokeCounter, signIn, signOut, startSetup, type OwnerView,
} from './owner.js';
import { dashboard, overviewPeriods, ownerOverview } from '../demo/analytics.js';
import { AssistantUnavailableError, createAssistant, type AssistantProvider } from '../demo/assistant.js';
import { maxSpokenCharacters, SpeechUnavailableError, type Speech } from '../demo/speech.js';
import { loadReportData, type ReportData } from './reports.js';
import { createProductCommand, decideMerge, listMergeSuggestions, listProducts, productChangesSchema } from './products.js';
import { createStaff, listStaff, STAFF_ROLES, updateStaff } from './staff.js';
import { TEST_BILLING, type BillingMode } from './billing.js';
import { requestOrigin } from './proxy.js';
import { authenticateDevice, DeviceAuthError, listOpenIssues, resolveIssue, type SyncDatabase } from './sync.js';

export type OwnerRequest = IncomingMessage & { requestId: string; owner?: OwnerView };
const COOKIE = 'stockroom_owner';
const PUBLIC_OWNER_ROUTES = new Set(['POST /api/owner/session', 'POST /api/owner/setup/start', 'POST /api/owner/setup/complete']);

const readCookie = (request: IncomingMessage) => /(?:^|;\s*)stockroom_owner=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1];

function sendJson(response: ServerResponse, status: number, body: object): void {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(body));
}

const CONTENT_TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml' };

/**
 * Express-level guards for everything under /api/owner and /owner, run before any route:
 * local-or-HTTPS only, same-origin for changes, and a valid owner session for every route not listed as public.
 * Default-deny: a new owner route is protected without anyone remembering to add a check.
 */
export function ownerMiddleware(options: { db: SyncDatabase; logger: LoggerService; now: () => Date; staticDir: string; trustProxy?: boolean }) {
  const { db, logger } = options;
  const staticRoot = existsSync(options.staticDir) ? realpathSync(options.staticDir) : null;
  return (request: OwnerRequest, response: ServerResponse, next: () => void) => {
    const path = (request.url ?? '').split('?')[0]!;
    const isApi = path.startsWith('/api/owner/') || path === '/api/owner';
    const isPage = path === '/owner' || path.startsWith('/owner/');
    if (!isApi && !isPage) return next();
    // This computer, or HTTPS: owner passwords and session cookies must not cross a network in plain HTTP.
    const origin = requestOrigin(request, options.trustProxy ?? false);
    if (origin.scheme !== 'https' && !origin.local) {
      logger.warn('owner.refused_remote', { requestId: request.requestId, path, remoteAddress: origin.address });
      return sendJson(response, 403, { code: 'OWNER_LOCAL_ONLY', message: 'The owner app opens only on the server computer until HTTPS is set up.', requestId: request.requestId });
    }
    if (isPage) return servePage(staticRoot, path, response);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      if (request.headers.origin !== `${origin.scheme}://${request.headers.host}`) {
        logger.warn('owner.refused_origin', { requestId: request.requestId, path, origin: request.headers.origin });
        return sendJson(response, 403, { code: 'OWNER_BAD_ORIGIN', requestId: request.requestId });
      }
    }
    if (PUBLIC_OWNER_ROUTES.has(`${request.method} ${path}`)) return next();
    const sessionToken = readCookie(request);
    if (!sessionToken) return sendJson(response, 401, { code: 'OWNER_UNAUTHENTICATED', requestId: request.requestId });
    authenticateOwner(db, sessionToken, options.now(), { background: request.headers['x-owner-background'] === '1' }).then(owner => {
      if (!owner) return sendJson(response, 401, { code: 'OWNER_UNAUTHENTICATED', requestId: request.requestId });
      request.owner = owner;
      next();
    }, error => {
      logger.error('owner.session_check_failed', error, { requestId: request.requestId });
      sendJson(response, 500, { code: 'OWNER_FAILED', requestId: request.requestId });
    });
  };
}

function servePage(root: string | null, path: string, response: ServerResponse): void {
  if (!root) return sendJson(response, 503, { code: 'OWNER_APP_NOT_BUILT', message: 'Build the owner app first: npm run owner:build' });
  const wanted = decodeURIComponent(path.replace(/^\/owner\/?/, '')) || 'index.html';
  let target = resolve(root, wanted);
  const inside = (file: string) => {
    const rel = relative(root, file);
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep);
  };
  // Client-side routes (and anything unknown) get the app shell.
  if (!inside(target) || !existsSync(target) || !statSync(target).isFile()) target = join(root, 'index.html');
  response.statusCode = 200;
  response.setHeader('content-type', CONTENT_TYPES[extname(target)] ?? 'application/octet-stream');
  response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('cache-control', target.endsWith('index.html') ? 'no-store' : 'public, max-age=3600');
  response.end(readFileSync(target));
}

const signInSchema = z.strictObject({ email: z.string().max(254), password: z.string().max(200), totpCode: z.string().max(10) });
const setupStartSchema = z.strictObject({ setupToken: z.string().min(20).max(100) });
const setupCompleteSchema = z.strictObject({ setupToken: z.string().min(20).max(100), password: z.string().max(200), totpCode: z.string().max(10) });
const enrolmentCodeSchema = z.strictObject({ branchId: z.enum(BRANCHES) });
const resolveSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
const enrolSchema = z.strictObject({
  deviceId: z.string().min(1).max(100), branchId: z.string().min(1).max(100).optional(), enrolmentCode: z.string().min(4).max(20), appVersion: z.string().max(40),
  /** How many test bills the counter holds; a live server refuses a counter that has any. */
  testBills: z.number().int().min(0).optional(),
  /** The counter's own last change number, so a restored counter (behind the server) is recognised (D3). */
  localLastSequence: z.number().int().min(0).optional(),
  /** Set when re-registering as a replacement for this (restored or revoked) device. */
  replaces: z.string().min(1).max(100).optional(),
});
const reconcileSchema = z.strictObject({
  replaces: z.string().min(1).max(100), lastSequence: z.number().int().min(0), lastAcknowledged: z.number().int().min(0),
  pending: z.array(z.strictObject({ operationId: z.string().min(1).max(100), sequence: z.number().int().positive() })).max(100_000),
});
const pin = z.string().regex(/^\d{6}$/);
const reportBranch = z.enum(['branch-a', 'branch-b']);
const assistantSchema = z.strictObject({
  branch: reportBranch,
  conversation: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(2000) })).min(1).max(20),
});
const transcribeSchema = z.strictObject({ audio: z.string().min(1).max(600_000).regex(/^[A-Za-z0-9+/]+=*$/), mimeType: z.enum(['audio/webm', 'audio/ogg', 'audio/wav', 'audio/mp4']) });
const speakSchema = z.strictObject({ text: z.string().trim().min(1).max(maxSpokenCharacters) });

/** What the assistant is told about where its figures come from, so it can say how current they are. */
function dataNote(data: ReportData, now: Date): string {
  const when = (iso: string | null) => (iso ? `${Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000))} minutes ago` : 'never (no counter connected)');
  return [
    `Figures come from the shop's billing counters as they last synced: Branch A ${when(data.freshness[0]?.lastSync ?? null)}, Branch B ${when(data.freshness[1]?.lastSync ?? null)}. Sales made since a counter last synced are not included yet; say so when it matters.`,
    data.includesTestBills ? 'Bills made while the counters are in test mode are included (the shop is still testing).' : 'Only real bills are included.',
    'Product stock levels have no reorder levels yet, so "low stock" means out of stock.',
  ].join(' ');
}
const staffCreateSchema = z.strictObject({ name: z.string().max(60), role: z.enum(STAFF_ROLES), branchIds: z.array(z.enum(BRANCHES)).min(1).max(2), pin });
const staffUpdateSchema = z.strictObject({ name: z.string().max(60).optional(), role: z.enum(STAFF_ROLES).optional(), branchIds: z.array(z.enum(BRANCHES)).min(1).max(2).optional(), active: z.boolean().optional(), pin: pin.optional() });

function parse<T extends z.ZodType>(schema: T, body: unknown, requestId: string): z.infer<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BadRequestException({ code: 'OWNER_INVALID', message: 'Check the entered values.', requestId });
  return parsed.data;
}

/** Owner web API (slice 4) and counter enrolment. Every handler here runs after ownerMiddleware. */
export function ownerControllers(options: {
  db: SyncDatabase; logger: LoggerService; now: () => Date; ownerKey: Buffer | null;
  /** Approved for real shop data on 2026-11-30 (requester); customer details never reach the server. */
  assistantProvider?: AssistantProvider | null; speech?: Speech | null;
  /** Behind a TLS-terminating proxy (TRUST_PROXY=1): scheme and client address come from its headers. */
  trustProxy?: boolean;
  /** Hosted server's public address (https://…), which counters must use. */
  publicUrl?: string | null;
  /** Test or live billing for this deployment. */
  billing?: BillingMode;
}) {
  const billing = options.billing ?? TEST_BILLING;
  const { db, logger, now } = options;
  const originOf = (request: IncomingMessage) => requestOrigin(request, options.trustProxy ?? false);
  const key = (requestId: string) => {
    if (!options.ownerKey) throw new ServiceUnavailableException({ code: 'OWNER_NOT_CONFIGURED', message: 'Owner sign-in is not set up on this server (OWNER_TOTP_KEY).', requestId });
    return options.ownerKey;
  };
  const owner = (request: OwnerRequest) => request.owner!;
  const inputError = (error: unknown, requestId: string): never => {
    if (error instanceof OwnerInputError) throw new BadRequestException({ code: 'OWNER_INVALID', message: error.message, requestId });
    throw error;
  };

  @Controller('api/owner')
  class OwnerController {
    @Post('session')
    @HttpCode(200)
    async signIn(@Req() request: OwnerRequest, @Res({ passthrough: true }) response: ServerResponse, @Body() body: unknown) {
      const input = parse(signInSchema, body, request.requestId);
      try {
        const session = await signIn(db, key(request.requestId), { ...input, now: now() });
        const secure = originOf(request).scheme === 'https' ? '; Secure' : '';
        response.setHeader('set-cookie', `${COOKIE}=${session.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${OWNER_LIMITS.sessionMs / 1000}${secure}`);
        logger.log('owner.signed_in', { requestId: request.requestId, ownerId: session.owner.id });
        return session.owner;
      } catch (error) {
        if (!(error instanceof OwnerAuthError)) throw error;
        // The reason is logged for the operator; the response is the same for every failure.
        logger.warn('owner.sign_in_failed', { requestId: request.requestId, reason: error.reason, remoteAddress: originOf(request).address });
        throw new UnauthorizedException({ code: 'SIGN_IN_FAILED', message: error.message, requestId: request.requestId });
      }
    }

    @Delete('session')
    @HttpCode(204)
    async signOut(@Req() request: OwnerRequest, @Res({ passthrough: true }) response: ServerResponse) {
      await signOut(db, readCookie(request)!);
      response.setHeader('set-cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      logger.log('owner.signed_out', { requestId: request.requestId, ownerId: owner(request).id });
    }

    @Get('me')
    me(@Req() request: OwnerRequest) {
      return owner(request);
    }

    @Post('setup/start')
    @HttpCode(200)
    async setupStart(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(setupStartSchema, body, request.requestId);
      try {
        return await startSetup(db, key(request.requestId), input.setupToken, now());
      } catch (error) {
        if (error instanceof OwnerInputError) logger.warn('owner.setup_refused', { requestId: request.requestId, reason: error.message });
        return inputError(error, request.requestId);
      }
    }

    @Post('setup/complete')
    @HttpCode(200)
    async setupComplete(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(setupCompleteSchema, body, request.requestId);
      try {
        const done = await completeSetup(db, key(request.requestId), { ...input, now: now() });
        logger.log('owner.setup_completed', { requestId: request.requestId, ownerId: done.id });
        return { email: done.email };
      } catch (error) {
        if (error instanceof OwnerInputError) logger.warn('owner.setup_refused', { requestId: request.requestId, reason: error.message });
        return inputError(error, request.requestId);
      }
    }

    /**
     * The addresses counters can use to reach this server (shown when connecting a counter). A hosted server gives its
     * public address only: its own network addresses are private to the host and no laptop can reach them.
     */
    @Get('server-info')
    serverInfo(@Req() request: OwnerRequest) {
      if (options.publicUrl) return { port: null, addresses: [], publicUrl: options.publicUrl };
      const addresses = Object.values(networkInterfaces()).flat()
        .filter(address => address && address.family === 'IPv4' && !address.internal)
        .map(address => address!.address);
      return { port: request.socket.localPort, addresses, publicUrl: null };
    }

    @Get('counters')
    counters() {
      return listCounters(db);
    }

    @Post('counters/:deviceId/revoke')
    @HttpCode(204)
    async revoke(@Req() request: OwnerRequest, @Param('deviceId') deviceId: string) {
      try {
        await revokeCounter(db, deviceId, now());
      } catch (error) {
        return inputError(error, request.requestId);
      }
      logger.warn('device.revoked', { requestId: request.requestId, ownerId: owner(request).id, deviceId });
    }

    @Post('enrolment-codes')
    @HttpCode(201)
    async enrolmentCode(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(enrolmentCodeSchema, body, request.requestId);
      const created = await createEnrolmentCode(db, { branchId: input.branchId, ownerId: owner(request).id, now: now() });
      logger.log('enrolment.code_created', { requestId: request.requestId, ownerId: owner(request).id, branchId: input.branchId, expiresAt: created.expiresAt });
      return created;
    }

    @Get('staff')
    staff() {
      return listStaff(db);
    }

    @Post('staff')
    @HttpCode(201)
    async addStaff(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(staffCreateSchema, body, request.requestId);
      try {
        const created = await createStaff(db, { ...input, now: now() });
        logger.log('staff.created', { requestId: request.requestId, ownerId: owner(request).id, staffId: created.id, role: created.role, branchIds: created.branchIds });
        return created;
      } catch (error) {
        return inputError(error, request.requestId);
      }
    }

    @Post('staff/:staffId')
    @HttpCode(200)
    async changeStaff(@Req() request: OwnerRequest, @Param('staffId') staffId: string, @Body() body: unknown) {
      const input = parse(staffUpdateSchema, body, request.requestId);
      if (!/^[0-9a-f-]{36}$/.test(staffId)) throw new BadRequestException({ code: 'OWNER_INVALID', requestId: request.requestId });
      try {
        const updated = await updateStaff(db, staffId, { ...input, now: now() });
        logger.log('staff.updated', {
          requestId: request.requestId, ownerId: owner(request).id, staffId, changed: Object.keys(input), role: updated.role, branchIds: updated.branchIds, active: updated.active,
        });
        return updated;
      } catch (error) {
        return inputError(error, request.requestId);
      }
    }

    @Get('products')
    products(@Req() request: OwnerRequest, @Query('branchId') branchId: string | undefined) {
      if (!(BRANCHES as readonly string[]).includes(branchId ?? '')) throw new BadRequestException({ code: 'OWNER_INVALID', message: 'Choose branch A or B.', requestId: request.requestId });
      return listProducts(db, branchId!);
    }

    /** D9: the owner's change goes to that branch's counters as a command; they apply it at their next sync, never mid-bill. */
    @Post('products/edit')
    @HttpCode(201)
    async editProduct(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(z.strictObject({ branchId: z.enum(BRANCHES), sku: z.string().min(1).max(100), changes: productChangesSchema }), body, request.requestId);
      try {
        const command = await createProductCommand(db, { ...input, ownerId: owner(request).id, now: now() });
        logger.log('product.command_created', { requestId: request.requestId, ownerId: owner(request).id, commandId: command.id, branchId: input.branchId, sku: input.sku, fields: Object.keys(input.changes) });
        return command;
      } catch (error) {
        return inputError(error, request.requestId);
      }
    }

    @Get('merges')
    merges() {
      return listMergeSuggestions(db);
    }

    /** D7: the owner confirms (or dismisses) that two branch products are the same item. */
    @Post('merges')
    @HttpCode(200)
    async decideMerge(@Req() request: OwnerRequest, @Body() body: unknown) {
      const product = z.strictObject({ branchId: z.enum(BRANCHES), sku: z.string().min(1).max(100) });
      const input = parse(z.strictObject({ a: product, b: product, decision: z.enum(['merged', 'dismissed']) }), body, request.requestId);
      try {
        const result = await decideMerge(db, { ...input, ownerId: owner(request).id, now: now() });
        logger.log('product.merge_decided', { requestId: request.requestId, ownerId: owner(request).id, decision: input.decision, a: input.a, b: input.b, groupId: result.groupId });
        return result;
      } catch (error) {
        return inputError(error, request.requestId);
      }
    }

    /** Owner overview on synced data (step 5b). Every report says how current each branch is. */
    @Get('reports/overview')
    async overview(@Req() request: OwnerRequest, @Query('scope') scope: string | undefined, @Query('period') period: string | undefined) {
      const parsed = z.object({ scope: z.enum(['both', 'branch-a', 'branch-b']), period: z.enum(overviewPeriods as [typeof overviewPeriods[number], ...typeof overviewPeriods[number][]]) }).safeParse({ scope, period });
      if (!parsed.success) throw new BadRequestException({ code: 'OWNER_INVALID', requestId: request.requestId });
      const data = await loadReportData(db, now(), { includeTestBills: !billing.live });
      return { ...ownerOverview(data.sales, parsed.data.scope, parsed.data.period, now()), freshness: data.freshness, includesTestBills: data.includesTestBills };
    }

    @Get('purchasing')
    async purchasing() {
      const { rows } = await db.query<{ id: string; branch_id: string; supplier_name: string; reference: string | null; status: string; created_at: Date; sku: string; ordered_quantity: number; received_quantity: number; unit_cost_paise: string | number }>(`
        SELECT po.id, po.branch_id, po.supplier_name, po.reference, po.status, po.created_at,
          pol.sku, pol.ordered_quantity, pol.received_quantity, pol.unit_cost_paise
        FROM purchase_order po JOIN purchase_order_line pol ON pol.purchase_order_id = po.id
        ORDER BY po.created_at DESC, pol.sku`);
      const orders = new Map<string, { purchaseOrderId: string; branchId: string; supplierName: string; reference: string | null; status: string; createdAt: string; lines: { sku: string; orderedQuantity: number; receivedQuantity: number; unitCostPaise: number }[] }>();
      for (const row of rows) {
        const line = { sku: row.sku, orderedQuantity: Number(row.ordered_quantity), receivedQuantity: Number(row.received_quantity), unitCostPaise: Number(row.unit_cost_paise) };
        const order = orders.get(row.id);
        if (order) order.lines.push(line);
        else orders.set(row.id, { purchaseOrderId: row.id, branchId: row.branch_id, supplierName: row.supplier_name, reference: row.reference, status: row.status, createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(), lines: [line] });
      }
      return [...orders.values()];
    }

    @Get('transfers')
    async transfers() {
      const { rows } = await db.query<{ id: string; source_branch_id: string; destination_branch_id: string; sku: string; quantity: number; status: string; accepted_quantity: number | null; short_quantity: number | null; dispatched_at: Date; received_at: Date | null }>(`
        SELECT id, source_branch_id, destination_branch_id, sku, quantity, status, accepted_quantity, short_quantity, dispatched_at, received_at
        FROM transfer ORDER BY dispatched_at DESC`);
      return rows.map(row => ({
        transferId: row.id, sourceBranchId: row.source_branch_id, destinationBranchId: row.destination_branch_id, sku: row.sku,
        quantity: Number(row.quantity), status: row.status, acceptedQuantity: row.accepted_quantity === null ? null : Number(row.accepted_quantity),
        shortQuantity: row.short_quantity === null ? null : Number(row.short_quantity),
        dispatchedAt: row.dispatched_at instanceof Date ? row.dispatched_at.toISOString() : new Date(row.dispatched_at).toISOString(),
        receivedAt: row.received_at === null ? null : (row.received_at instanceof Date ? row.received_at.toISOString() : new Date(row.received_at).toISOString()),
      }));
    }

    @Get('returns')
    async returns() {
      const { rows } = await db.query<{ id: string; checkout_id: string; branch_id: string; created_at: Date; sku: string; quantity: number; resaleable: boolean }>(`
        SELECT sr.id, sr.checkout_id, sr.branch_id, sr.created_at, rl.sku, rl.quantity, rl.resaleable
        FROM sale_return sr JOIN sale_return_line rl ON rl.return_id = sr.id
        ORDER BY sr.created_at DESC, rl.sku`);
      const returns = new Map<string, { returnId: string; checkoutId: string; branchId: string; createdAt: string; lines: { sku: string; quantity: number; resaleable: boolean }[] }>();
      for (const row of rows) {
        const line = { sku: row.sku, quantity: Number(row.quantity), resaleable: row.resaleable };
        const existing = returns.get(row.id);
        if (existing) existing.lines.push(line);
        else returns.set(row.id, { returnId: row.id, checkoutId: row.checkout_id, branchId: row.branch_id, createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(), lines: [line] });
      }
      return [...returns.values()];
    }

    @Get('reports/branch')
    async branchReport(@Req() request: OwnerRequest, @Query('branch') branch: string | undefined) {
      const parsed = reportBranch.safeParse(branch);
      if (!parsed.success) throw new BadRequestException({ code: 'OWNER_INVALID', requestId: request.requestId });
      const data = await loadReportData(db, now(), { includeTestBills: !billing.live });
      const { stockValuePaise: _sellingValue, ...charts } = dashboard(data.sales, data.products, parsed.data, now());
      return { ...charts, freshness: data.freshness, includesTestBills: data.includesTestBills };
    }

    @Post('assistant')
    @HttpCode(200)
    async assistant(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(assistantSchema, body, request.requestId);
      const data = await loadReportData(db, now(), { includeTestBills: !billing.live });
      const ask = createAssistant({ allSales: () => data.sales, catalog: () => data.products, records: () => data.records }, options.assistantProvider ?? null, { dataNote: () => dataNote(data, now()) });
      try {
        const answer = await ask(input.branch, input.conversation, now());
        // The question and answer are not logged: only who asked, and that it was answered.
        logger.log('owner.assistant_answered', { requestId: request.requestId, ownerId: owner(request).id, turns: input.conversation.length, chart: answer.chart !== null });
        return answer;
      } catch (error) {
        if (!(error instanceof AssistantUnavailableError)) throw error;
        logger.warn('owner.assistant_unavailable', { requestId: request.requestId, ownerId: owner(request).id, status: error.status });
        throw new HttpException({ code: 'AI_UNAVAILABLE', message: error.message, requestId: request.requestId }, error.status);
      }
    }

    @Post('transcribe')
    @HttpCode(200)
    async transcribe(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(transcribeSchema, body, request.requestId);
      if (!options.speech) throw new ServiceUnavailableException({ code: 'SPEECH_UNAVAILABLE', message: 'Voice is not set up on this server (SARVAM_API_KEY).', requestId: request.requestId });
      try {
        const text = await options.speech.transcribe(Buffer.from(input.audio, 'base64'), input.mimeType);
        logger.log('owner.voice_transcribed', { requestId: request.requestId, ownerId: owner(request).id, audioBytes: Math.floor(input.audio.length * 0.75) });
        return { text };
      } catch (error) {
        if (!(error instanceof SpeechUnavailableError)) throw error;
        logger.warn('owner.voice_unavailable', { requestId: request.requestId, ownerId: owner(request).id, status: error.status });
        throw new HttpException({ code: 'SPEECH_UNAVAILABLE', message: error.message, requestId: request.requestId }, error.status);
      }
    }

    @Post('speak')
    @HttpCode(200)
    async speak(@Req() request: OwnerRequest, @Body() body: unknown) {
      const input = parse(speakSchema, body, request.requestId);
      if (!options.speech) throw new ServiceUnavailableException({ code: 'SPEECH_UNAVAILABLE', message: 'Voice is not set up on this server (SARVAM_API_KEY).', requestId: request.requestId });
      try {
        const audio = await options.speech.speak(input.text);
        logger.log('owner.voice_spoken', { requestId: request.requestId, ownerId: owner(request).id, characters: input.text.length });
        return { audio: Buffer.from(audio).toString('base64'), mimeType: 'audio/mpeg' };
      } catch (error) {
        if (!(error instanceof SpeechUnavailableError)) throw error;
        logger.warn('owner.voice_unavailable', { requestId: request.requestId, ownerId: owner(request).id, status: error.status });
        throw new HttpException({ code: 'SPEECH_UNAVAILABLE', message: error.message, requestId: request.requestId }, error.status);
      }
    }

    @Get('issues')
    issues() {
      return listOpenIssues(db);
    }

    @Post('issues/:issueId/resolve')
    @HttpCode(200)
    async resolve(@Req() request: OwnerRequest, @Param('issueId') issueId: string, @Body() body: unknown) {
      const input = parse(resolveSchema, body, request.requestId);
      if (!/^[0-9a-f-]{36}$/.test(issueId)) throw new BadRequestException({ code: 'OWNER_INVALID', requestId: request.requestId });
      try {
        const result = await resolveIssue(db, issueId, { by: owner(request).name, reason: input.reason, now: now(), ownerId: owner(request).id });
        logger.log('sync.issue_resolved', { requestId: request.requestId, ownerId: owner(request).id, issueId, deviceId: result.deviceId, resumed: result.resumed });
        return result;
      } catch (error) {
        if (error instanceof Error && /^(No issue|Issue .* is already)/.test(error.message)) throw new ConflictException({ code: 'ISSUE_NOT_OPEN', message: error.message, requestId: request.requestId });
        throw error;
      }
    }
  }

  // Failed enrolment attempts per address, so short codes cannot be guessed. In memory: resets when the server restarts.
  const failures = new Map<string, { count: number; until: number }>();
  @Controller('sync/v1')
  class EnrolController {
    @Post('enrol')
    @HttpCode(200)
    async enrol(@Req() request: OwnerRequest, @Body() body: unknown) {
      // Behind a proxy every request shares the proxy's address, so the client's address comes from its header.
      const address = originOf(request).address;
      const record = failures.get(address);
      if (record && record.count >= 10 && record.until > Date.now()) {
        logger.warn('enrolment.rate_limited', { requestId: request.requestId, remoteAddress: address });
        throw new HttpException({ code: 'ENROL_RATE_LIMITED', message: 'Too many wrong codes. Wait 15 minutes and try again.', requestId: request.requestId }, 429);
      }
      const input = parse(enrolSchema, body, request.requestId);
      try {
        const result = await enrolDevice(db, {
          deviceId: input.deviceId, branchId: input.branchId, code: input.enrolmentCode, appVersion: input.appVersion, now: now(), localLastSequence: input.localLastSequence, replaces: input.replaces, live: billing.live, testBills: input.testBills,
        });
        failures.delete(address);
        logger.log('enrolment.completed', { requestId: request.requestId, deviceId: input.deviceId, branchId: result.branchId, appVersion: input.appVersion, rekeyed: result.rekeyed, replaced: result.replaced });
        return { secret: result.secret, branchId: result.branchId, invoiceFloors: result.invoiceFloors, skuFloors: result.skuFloors, billing };
      } catch (error) {
        if (!(error instanceof EnrolmentError)) throw error;
        if (error.reason === 'invalid_code') {
          const current = failures.get(address);
          failures.set(address, { count: (current && current.until > Date.now() ? current.count : 0) + 1, until: Date.now() + 15 * 60_000 });
        }
        logger.warn('enrolment.failed', { requestId: request.requestId, deviceId: input.deviceId, branchId: input.branchId, reason: error.reason, remoteAddress: address });
        throw new HttpException({ code: `ENROL_${error.reason.toUpperCase()}`, message: error.message, requestId: request.requestId }, ['revoked', 'restored', 'branch_has_counter', 'test_bills'].includes(error.reason) ? 409 : 400);
      }
    }
  }

  @Controller('sync/v1')
  class ReconcileController {
    /** D3: a replacement counter lines up with the server before it sends anything. Authenticated as the replacement. */
    @Post('reconcile')
    @HttpCode(200)
    async reconcile(@Req() request: OwnerRequest, @Headers('x-device-id') deviceId: string | undefined, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
      const secret = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
      if (!deviceId || !secret) throw new UnauthorizedException({ code: 'DEVICE_UNAUTHENTICATED', requestId: request.requestId });
      try {
        await authenticateDevice(db, deviceId, secret);
      } catch (error) {
        if (error instanceof DeviceAuthError) {
          logger.warn('sync.auth_refused', { requestId: request.requestId, deviceId, reason: error.message });
          throw new UnauthorizedException({ code: 'DEVICE_UNAUTHENTICATED', requestId: request.requestId });
        }
        throw error;
      }
      const input = parse(reconcileSchema, body, request.requestId);
      try {
        const result = await reconcileReplacement(db, { deviceId, ...input, now: now() });
        logger.warn('sync.reconciled', {
          requestId: request.requestId, deviceId, replaces: input.replaces, known: result.known.length, remaining: input.pending.length - result.known.length, startAfter: result.startAfter, lost: result.lost,
        });
        return result;
      } catch (error) {
        if (!(error instanceof EnrolmentError)) throw error;
        logger.warn('sync.reconcile_refused', { requestId: request.requestId, deviceId, replaces: input.replaces, reason: error.reason });
        throw new HttpException({ code: `RECONCILE_${error.reason.toUpperCase()}`, message: error.message, requestId: request.requestId }, 409);
      }
    }
  }

  return [OwnerController, EnrolController, ReconcileController];
}

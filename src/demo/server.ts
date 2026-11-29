import 'reflect-metadata';
import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpException, Module, Post, Query, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { dashboard, overviewPeriods, ownerOverview } from './analytics.js';
import { AssistantUnavailableError, createAssistant, resolveProvider, type AssistantProvider } from './assistant.js';
import { sampleCatalog } from './catalog.js';
import { generateSampleHistory } from './history.js';
import { maxSpokenCharacters, resolveSpeech, SpeechUnavailableError, type Speech } from './speech.js';
import { DemoGenerationError, DemoStore, DemoStoreError } from './store.js';
import { lineDiscountSchema } from './client.js';

const saleSchema = z.object({
  generation: z.string().uuid(),
  checkoutId: z.string().trim().min(1).max(128),
  branch: z.enum(['branch-a', 'branch-b']),
  buyerName: z.string().max(80).optional(),
  buyerPhone: z.string().max(20).optional(),
  salespersonName: z.string().max(60).optional(),
  lines: z.array(z.object({ sku: z.string().trim().min(1).max(128), quantity: z.number().int().positive().safe(), discount: lineDiscountSchema.optional() }).strict()).min(1).max(100),
}).strict();
const demoOrigin = 'http://127.0.0.1:5174';
const branchQuery = z.enum(['branch-a', 'branch-b']);
const assistantSchema = z.object({
  branch: z.enum(['branch-a', 'branch-b']),
  conversation: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(2000) }).strict()).min(1).max(20),
}).strict().refine(body => body.conversation[body.conversation.length - 1]?.role === 'user' && body.conversation[0]?.role === 'user');
const branch = z.enum(['branch-a', 'branch-b']);
// About 25 seconds of Opus audio is well under 300 KB; base64 adds a third.
const transcribeSchema = z.object({ audio: z.string().min(1).max(600_000).regex(/^[A-Za-z0-9+/]+=*$/), mimeType: z.enum(['audio/webm', 'audio/ogg', 'audio/wav', 'audio/mp4']) }).strict();
const speakSchema = z.object({ text: z.string().trim().min(1).max(maxSpokenCharacters) }).strict();
const operation = { generation: z.string().uuid(), operationId: z.string().trim().min(1).max(128) };
const quantity = z.number().int().positive().max(10_000);
const productSchema = z.object({ ...operation, sku: z.string().trim().min(3).max(40), name: z.string().trim().min(1).max(80), detail: z.string().max(80).optional(), barcode: z.string().max(32).optional(), category: z.string().trim().min(1).max(40), pricePaise: z.number().int().positive().max(100_000_000), reorder: z.number().int().nonnegative().max(10_000) }).strict();
const linkBarcodeSchema = z.object({ ...operation, sku: z.string().trim().min(1).max(40), barcode: z.string().trim().min(1).max(32) }).strict();
const receiptSchema = z.object({ ...operation, branch, sku: z.string().trim().min(1).max(40), quantity, supplierReference: z.string().max(80).optional() }).strict();
const returnSchema = z.object({ ...operation, branch, checkoutId: z.string().trim().min(1).max(128), lines: z.array(z.object({ sku: z.string().trim().min(1).max(40), quantity, resaleable: z.boolean() }).strict()).min(1).max(100) }).strict();
const transferSchema = z.object({ ...operation, from: branch, sku: z.string().trim().min(1).max(40), quantity }).strict();
const transferSyncSchema = z.object({ generation: z.string().uuid(), operationId: z.string().max(128).optional(), transferNo: z.string().trim().min(1).max(40) }).strict();
const transferReceiveSchema = z.object({ ...operation, branch, transferNo: z.string().trim().min(1).max(40), acceptedQuantity: z.number().int().nonnegative().max(10_000) }).strict();

export async function createDemoServer(options: { assistantProvider?: AssistantProvider | null; speech?: Speech | null; now?: () => Date } = {}): Promise<INestApplication> {
  const now = options.now ?? (() => new Date());
  const store = new DemoStore(sampleCatalog, generateSampleHistory(sampleCatalog, now()));
  const speech = options.speech === undefined ? resolveSpeech() : options.speech;
  const speechOff = () => new HttpException({ code: 'SPEECH_UNAVAILABLE', message: 'Voice is not set up: add SARVAM_API_KEY to the .env file and restart the demo.' }, 503);
  const ask = createAssistant(store, options.assistantProvider === undefined ? resolveProvider() : options.assistantProvider);

  /** Validates a demo operation, applies it and returns the result with the updated catalog. */
  function operate<T extends z.ZodType, R>(schema: T, payload: unknown, apply: (request: z.infer<T>) => R) {
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new BadRequestException({ code: 'DEMO_INVALID', message: 'Check the entered values and try again.' });
    try {
      return { demo: true, generation: store.generation(), result: apply(parsed.data), products: store.catalog() };
    } catch (error) {
      if (error instanceof DemoGenerationError) throw new ConflictException({ code: 'DEMO_RESET', message: 'The fictional demo data was reset.' });
      if (error instanceof DemoStoreError) throw new ConflictException({ code: 'DEMO_REJECTED', message: error.message });
      throw error;
    }
  }

  @Controller('api/demo')
  class DemoController {
    @Get('catalog')
    catalog() {
      return { demo: true, generation: store.generation(), products: store.catalog() };
    }

    @Post('sales')
    @HttpCode(200)
    checkout(@Body() payload: unknown) {
      const parsed = saleSchema.safeParse(payload);
      if (!parsed.success) throw new BadRequestException({ code: 'DEMO_INVALID', message: 'Invalid demo sale.' });
      try {
        return { demo: true, generation: store.generation(), sale: store.checkout(parsed.data), products: store.catalog() };
      } catch (error) {
        if (error instanceof DemoGenerationError) throw new ConflictException({ code: 'DEMO_RESET', message: 'The fictional demo data was reset.' });
        if (error instanceof DemoStoreError) throw new ConflictException({ code: 'DEMO_REJECTED', message: 'Demo sale could not be completed. Check stock and try again.' });
        throw error;
      }
    }

    @Get('analytics')
    analytics(@Query('branch') branch: unknown) {
      const parsed = branchQuery.safeParse(branch);
      if (!parsed.success) throw new BadRequestException({ code: 'DEMO_INVALID', message: 'Unknown branch.' });
      return { demo: true, sample: true, ...dashboard(store.allSales(), store.catalog(), parsed.data, now()) };
    }

    @Get('overview')
    overview(@Query('scope') scope: unknown, @Query('period') period: unknown) {
      const parsedScope = z.enum(['both', 'branch-a', 'branch-b']).safeParse(scope);
      const parsedPeriod = z.enum(overviewPeriods as [typeof overviewPeriods[number], ...typeof overviewPeriods[number][]]).safeParse(period);
      if (!parsedScope.success || !parsedPeriod.success) throw new BadRequestException({ code: 'DEMO_INVALID', message: 'Unknown scope or period.' });
      return { demo: true, sample: true, ...ownerOverview(store.allSales(), parsedScope.data, parsedPeriod.data, now()) };
    }

    @Post('assistant')
    @HttpCode(200)
    async assistant(@Body() payload: unknown) {
      const parsed = assistantSchema.safeParse(payload);
      if (!parsed.success) throw new BadRequestException({ code: 'DEMO_INVALID', message: 'Ask a question of up to 2,000 characters.' });
      try {
        return { demo: true, ...(await ask(parsed.data.branch, parsed.data.conversation, now())) };
      } catch (error) {
        if (error instanceof AssistantUnavailableError) throw new HttpException({ code: 'AI_UNAVAILABLE', message: error.message }, error.status);
        throw error;
      }
    }

    @Post('transcribe')
    @HttpCode(200)
    async transcribeQuestion(@Body() payload: unknown) {
      const parsed = transcribeSchema.safeParse(payload);
      if (!parsed.success) throw new BadRequestException({ code: 'DEMO_INVALID', message: 'Record a question of up to 25 seconds.' });
      if (!speech) throw speechOff();
      try {
        return { demo: true, text: await speech.transcribe(Buffer.from(parsed.data.audio, 'base64'), parsed.data.mimeType) };
      } catch (error) {
        if (error instanceof SpeechUnavailableError) throw new HttpException({ code: 'SPEECH_UNAVAILABLE', message: error.message }, error.status);
        throw error;
      }
    }

    @Post('speak')
    @HttpCode(200)
    async speakAnswer(@Body() payload: unknown) {
      const parsed = speakSchema.safeParse(payload);
      if (!parsed.success) throw new BadRequestException({ code: 'DEMO_INVALID', message: 'Only answers of up to 2,500 characters can be read aloud.' });
      if (!speech) throw speechOff();
      try {
        return { demo: true, audio: Buffer.from(await speech.speak(parsed.data.text)).toString('base64'), mimeType: 'audio/mpeg' };
      } catch (error) {
        if (error instanceof SpeechUnavailableError) throw new HttpException({ code: 'SPEECH_UNAVAILABLE', message: error.message }, error.status);
        throw error;
      }
    }

    @Get('records')
    records() {
      return { demo: true, generation: store.generation(), ...store.records() };
    }

    @Post('products')
    @HttpCode(200)
    createProduct(@Body() payload: unknown) {
      return operate(productSchema, payload, request => store.createProduct(request));
    }

    @Post('products/barcodes')
    @HttpCode(200)
    linkBarcode(@Body() payload: unknown) {
      return operate(linkBarcodeSchema, payload, request => store.linkBarcode(request));
    }

    @Post('receipts')
    @HttpCode(200)
    receive(@Body() payload: unknown) {
      return operate(receiptSchema, payload, request => store.receiveStock(request));
    }

    @Post('returns')
    @HttpCode(200)
    returnItems(@Body() payload: unknown) {
      return operate(returnSchema, payload, request => store.returnItems(request));
    }

    @Post('transfers')
    @HttpCode(200)
    dispatchTransfer(@Body() payload: unknown) {
      return operate(transferSchema, payload, request => store.dispatchTransfer(request));
    }

    @Post('transfers/sync')
    @HttpCode(200)
    syncTransfer(@Body() payload: unknown) {
      return operate(transferSyncSchema, payload, request => store.syncTransfer(request));
    }

    @Post('transfers/receive')
    @HttpCode(200)
    receiveTransfer(@Body() payload: unknown) {
      return operate(transferReceiveSchema, payload, request => store.receiveTransfer(request));
    }

    @Post('reset')
    @HttpCode(200)
    reset() {
      store.reset();
      return { demo: true, generation: store.generation(), products: store.catalog() };
    }
  }

  @Module({ controllers: [DemoController] })
  class DemoModule {}

  // NestExpressApplication's own type needs @types/express, which is not installed; this is its useBodyParser signature.
  const application = await NestFactory.create<INestApplication & { useBodyParser(type: 'json', options: { limit: string }): void }>(DemoModule, { logger: false });
  application.useBodyParser('json', { limit: '700kb' });
  application.use((request: IncomingMessage, response: ServerResponse, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'GET' && request.headers.origin && request.headers.origin !== demoOrigin) {
      response.statusCode = 403;
      response.end();
      return;
    }
    next();
  });
  return application;
}
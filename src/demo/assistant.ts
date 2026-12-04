import Anthropic from '@anthropic-ai/sdk';
import * as z from 'zod/v4';
import { inventory, periods, salesByCategory, salesSummary, topProducts, dailySales, type BranchScope } from './analytics.js';
import type { Branch, DemoStore } from './store.js';

/**
 * Owner Q&A assistant for the local demo. Claude answers only through the read-only
 * lookups below, which run in this process over the fictional demo data; it has no
 * tool that changes stock, sales or products. Customer names and phone numbers are
 * never passed to it.
 */
export interface AssistantTurn {
  role: 'user' | 'assistant';
  text: string;
}

const piiPatterns: readonly [RegExp, string][] = [
  [/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi, '[GSTIN REDACTED]'],
  [/\b(?:\+?91[\s-]?)?[6-9](?:[\s-]?\d){9}\b/g, '[PHONE REDACTED]'],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL REDACTED]'],
  [/\b(customer|supplier|vendor)(?:\s+name)?(?:\s*(?:is|named|:)\s*|\s+)([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/gi, '$1 [NAME REDACTED]'],
  [/\baddress\s*[:=]\s*[^.!?\n]+/gi, 'address [REDACTED]'],
  [/\b[\w#.,/-]+(?:\s+[\w#.,/-]+){0,10}\s+\d{6}\b/g, '[ADDRESS REDACTED]'],
];

export function redactPromptPii(text: string): string {
  return piiPatterns.reduce((redacted, [pattern, replacement]) => redacted.replace(pattern, replacement), text);
}

export interface AssistantChart {
  title: string;
  kind: 'bar' | 'line';
  unit: 'rupees' | 'units';
  points: { label: string; value: number }[];
}

export interface AssistantAnswer {
  answer: string;
  chart: AssistantChart | null;
}

export class AssistantUnavailableError extends Error {
  constructor(message: string, readonly status: 429 | 502 | 503) {
    super(message);
  }
}

const rupees = (paise: number) => Math.round(paise) / 100;
const branchNames: Record<Branch, string> = { 'branch-a': 'Branch A', 'branch-b': 'Branch B' };
const period = z.enum(periods as [typeof periods[number], ...typeof periods[number][]]).describe('Time period, in the shop\'s local time.');
const branchScope = z.enum(['branch-a', 'branch-b', 'both']).describe('Which branch to look at, or both.');

interface LocalTool {
  name: string;
  description: string;
  inputSchema: Anthropic.Tool.InputSchema;
  /** Validates the model's input against the schema, then runs the read-only lookup. */
  run: (input: unknown) => string;
}

function tool<S extends z.ZodType>(definition: { name: string; description: string; inputSchema: S; run: (input: z.infer<S>) => string }): LocalTool {
  return {
    name: definition.name,
    description: definition.description,
    inputSchema: z.toJSONSchema(definition.inputSchema) as Anthropic.Tool.InputSchema,
    run: input => definition.run(definition.inputSchema.parse(input)),
  };
}

/** What the assistant reads: the demo store, or the owner app's view of the central records. */
export type AssistantData = Pick<DemoStore, 'allSales' | 'catalog' | 'records'>;

function tools(store: AssistantData, now: Date, setChart: (chart: AssistantChart) => void): LocalTool[] {
  const sales = () => store.allSales();
  const json = (value: unknown) => JSON.stringify(value);
  return [
    tool({
      name: 'get_sales_summary',
      description: 'Total sales value (rupees), number of bills, units sold and average bill for a period, with a per-branch breakdown.',
      inputSchema: z.object({ period, branch: branchScope }),
      run: ({ period: chosen, branch }) => {
        const summary = salesSummary(sales(), chosen, branch as BranchScope, now);
        return json({ ...summary, totalRupees: rupees(summary.totalPaise), averageBillRupees: rupees(summary.averageBillPaise), totalPaise: undefined, averageBillPaise: undefined, byBranch: summary.byBranch.map(item => ({ branch: item.branch, totalRupees: rupees(item.totalPaise), bills: item.bills })) });
      },
    }),
    tool({
      name: 'get_daily_sales',
      description: 'Sales value (rupees) and bills for each day over the last N days including today. Use for trends or a day-by-day chart.',
      inputSchema: z.object({ branch: branchScope, days: z.number().int().min(1).max(30) }),
      run: ({ branch, days }) => json(dailySales(sales(), branch as BranchScope, now, days).map(day => ({ date: day.date, totalRupees: rupees(day.totalPaise), bills: day.bills }))),
    }),
    tool({
      name: 'get_top_products',
      description: 'Best-selling products for a period, ranked by units sold or by sales value.',
      inputSchema: z.object({ period, branch: branchScope, rankBy: z.enum(['units', 'revenue']), limit: z.number().int().min(1).max(20) }),
      run: ({ period: chosen, branch, rankBy, limit }) => json(topProducts(sales(), chosen, branch as BranchScope, now, rankBy, limit).map(item => ({ ...item, revenueRupees: rupees(item.revenuePaise), revenuePaise: undefined }))),
    }),
    tool({
      name: 'get_sales_by_category',
      description: 'Units and sales value (rupees) per product category for a period.',
      inputSchema: z.object({ period, branch: branchScope }),
      run: ({ period: chosen, branch }) => json(salesByCategory(sales(), chosen, branch as BranchScope, now).map(item => ({ category: item.category, units: item.units, revenueRupees: rupees(item.revenuePaise) }))),
    }),
    tool({
      name: 'get_inventory',
      description: 'Current stock per product and branch with reorder level, selling price and stock value at selling price. Filter to low stock (at or below reorder level) or out of stock.',
      inputSchema: z.object({ branch: branchScope, filter: z.enum(['all', 'low', 'out_of_stock']) }),
      run: ({ branch, filter }) => json(inventory(store.catalog(), branch as BranchScope, filter).map(row => ({ ...row, priceRupees: rupees(row.pricePaise), stockValueRupees: rupees(row.stockValuePaise), pricePaise: undefined, stockValuePaise: undefined }))),
    }),
    tool({
      name: 'get_stock_movements',
      description: 'Recent stock changes, newest first: sales, deliveries received, returns and transfers.',
      inputSchema: z.object({ branch: branchScope, limit: z.number().int().min(1).max(50) }),
      run: ({ branch, limit }) => json(store.records().movements.filter(move => branch === 'both' || move.branch === branch).slice(0, limit).map(move => ({ at: move.at, type: move.kind, branch: branchNames[move.branch], product: move.name, change: move.change, balanceAfter: move.balanceAfter, reference: move.reference, note: move.note }))),
    }),
    tool({
      name: 'get_transfers',
      description: 'Transfers between branches since the last reset, with status (in transit, received, or arrived short).',
      inputSchema: z.object({}),
      run: () => json(store.records().transfers.map(item => ({ transferNo: item.transferNo, product: item.name, from: branchNames[item.from], to: branchNames[item.to], quantity: item.quantity, status: item.status, synced: item.synced, accepted: item.acceptedQuantity ?? null, short: item.shortQuantity ?? null }))),
    }),
    tool({
      name: 'show_chart',
      description: 'Show one small chart under your answer. Use it only when a chart helps (a trend over days, or comparing several products, categories or branches), and only with figures returned by the other tools.',
      inputSchema: z.object({
        title: z.string().min(1).max(80),
        kind: z.enum(['bar', 'line']),
        unit: z.enum(['rupees', 'units']),
        points: z.array(z.object({ label: z.string().min(1).max(24), value: z.number().min(0).max(1e9) })).min(1).max(31),
      }),
      run: chart => {
        setChart(chart);
        return 'Chart shown to the owner.';
      },
    }),
  ];
}

const DEMO_DATA_NOTE = 'All data is fictional demo data: about 30 days of sample sales history plus anything done in the demo since it was last reset. Today\'s sales come only from the demo.';

function systemPrompt(now: Date, branch: Branch, dataNote: string): string {
  return [
    'You are the shop assistant inside Stockroom, an inventory and billing app for a two-branch electronics shop in Pune. You answer the owner\'s questions about sales and stock.',
    dataNote,
    'Get every figure from the tools. Never estimate, invent or recall numbers. If the tools cannot answer a question, say what you can answer instead.',
    'You can only read data. If asked to change stock, prices, sales or products, explain that the owner must do that in the app.',
    'Reply in the language of the owner\'s latest question. If it is in Marathi (often spoken, so it may mix in English product names), reply in simple spoken-style Marathi in Devanagari; keep product names as they are. Branch A is शाखा अ and Branch B is शाखा ब.',
    'Write plain text for a busy shop owner: lead with the answer in one sentence, then at most four short lines of detail. Use Indian rupee formatting such as ₹1,24,500. No markdown headings, tables or bold.',
    `Today is ${now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}. The owner is currently viewing ${branchNames[branch]}; if a question does not name a branch, answer for both branches and mention the split.`,
  ].join('\n');
}

/** Which service carries the Claude requests: Anthropic directly, or OpenRouter's Anthropic-compatible endpoint. */
export interface AssistantProvider {
  client: Anthropic;
  model: string;
  name: 'Anthropic' | 'OpenRouter';
}

export function resolveProvider(env: NodeJS.ProcessEnv = process.env): AssistantProvider | null {
  if (env.ENABLE_AI_FEATURES !== 'true') return null;
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return { client: new Anthropic(), model: 'claude-opus-5-5', name: 'Anthropic' };
  if (env.OPENROUTER_API_KEY) {
    return { client: new Anthropic({ baseURL: 'https://openrouter.ai/api', authToken: env.OPENROUTER_API_KEY, apiKey: null }), model: 'anthropic/claude-opus-5.5', name: 'OpenRouter' };
  }
  return null;
}

const maxToolRounds = 8;

/** `dataNote` tells the model where the figures come from (the demo, or the counters as last synced). */
export function createAssistant(store: AssistantData, provider: AssistantProvider | null = resolveProvider(), options: { dataNote?: () => string } = {}) {
  return async function ask(branch: Branch, conversation: AssistantTurn[], now = new Date()): Promise<AssistantAnswer> {
    if (!provider) throw new AssistantUnavailableError('The AI assistant is not set up yet. Ask whoever runs the server to add the AI key (OPENROUTER_API_KEY or ANTHROPIC_API_KEY) and restart it.', 503);
    let chart: AssistantChart | null = null;
    const available = tools(store, now, next => { chart = next; });
    const definitions: Anthropic.Tool[] = available.map(item => ({ name: item.name, description: item.description, input_schema: item.inputSchema }));
    const messages: Anthropic.MessageParam[] = conversation.map(turn => ({ role: turn.role, content: redactPromptPii(turn.text) }));
    try {
      for (let round = 0; round < maxToolRounds; round += 1) {
        const response = await provider.client.messages.create({
          model: provider.model,
          max_tokens: 16000,
          output_config: { effort: 'low' },
          system: systemPrompt(now, branch, options.dataNote?.() ?? DEMO_DATA_NOTE),
          tools: definitions,
          messages,
        });
        if (response.stop_reason === 'refusal') return { answer: 'I can\'t help with that question. Try asking about sales, products or stock.', chart: null };
        const calls = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
        if (response.stop_reason !== 'tool_use' || calls.length === 0) {
          const answer = response.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n').trim();
          return { answer: answer || 'I could not find an answer to that. Try rephrasing the question.', chart };
        }
        // Run every requested lookup and return all results together in one user turn.
        const results: Anthropic.ToolResultBlockParam[] = calls.map(call => {
          const local = available.find(item => item.name === call.name);
          if (!local) return { type: 'tool_result', tool_use_id: call.id, content: `Unknown tool ${call.name}.`, is_error: true };
          try {
            return { type: 'tool_result', tool_use_id: call.id, content: local.run(call.input) };
          } catch (error) {
            const detail = error instanceof z.ZodError ? 'The input did not match the tool schema.' : 'The lookup failed.';
            return { type: 'tool_result', tool_use_id: call.id, content: detail, is_error: true };
          }
        });
        messages.push({ role: 'assistant', content: response.content }, { role: 'user', content: results });
      }
      return { answer: 'That question needed too many lookups. Try asking something more specific.', chart };
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) throw new AssistantUnavailableError('The AI assistant is not set up: the Anthropic API key is missing or invalid.', 503);
      if (error instanceof Anthropic.RateLimitError) throw new AssistantUnavailableError('The AI assistant is busy. Wait a moment and ask again.', 429);
      if (error instanceof Anthropic.APIConnectionError) throw new AssistantUnavailableError('Could not reach the AI service. Check the internet connection.', 502);
      if (error instanceof Anthropic.APIError) throw new AssistantUnavailableError('The AI service returned an error. Try again.', 502);
      // Missing credentials surface as a plain Error before any request is sent. Log the
      // real cause for the presenter and show the owner a setup message.
      process.stderr.write(`AI assistant unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
      throw new AssistantUnavailableError('The AI service could not be reached with the configured key. Ask whoever runs the server to check the AI key and restart it.', 503);
    }
  };
}

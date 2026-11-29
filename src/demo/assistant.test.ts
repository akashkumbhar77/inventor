import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { AssistantUnavailableError, createAssistant, resolveProvider, type AssistantProvider } from './assistant.js';
import { sampleCatalog } from './catalog.js';
import { DemoStore } from './store.js';

type CreateParams = { model: string; tools: { name: string }[]; messages: Anthropic.MessageParam[] };

/** A stand-in provider: each call to messages.create returns the next scripted response. */
function scripted(...responses: ((params: CreateParams) => unknown)[]) {
  const calls: CreateParams[] = [];
  const provider = {
    name: 'Anthropic',
    model: 'claude-opus-5-5',
    client: { messages: { create: async (params: CreateParams) => { calls.push(structuredClone(params)); return responses[calls.length - 1]!(params); } } },
  } as unknown as AssistantProvider;
  return { provider, calls };
}

const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
/** The demo sale below is stamped with the real clock, so ask about the same day. */
const now = new Date();

describe('owner assistant', () => {
  it('runs the requested read-only lookups in rupees, returns all results together and can attach a chart', async () => {
    const store = new DemoStore(sampleCatalog);
    store.checkout({ generation: store.generation(), checkoutId: 'sale-1', branch: 'branch-a', buyerName: 'Private Person', buyerPhone: '98765 43210', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }] });
    const { provider, calls } = scripted(
      () => ({ stop_reason: 'tool_use', content: [
        toolUse('t1', 'get_sales_summary', { period: 'today', branch: 'both' }),
        toolUse('t2', 'get_stock_movements', { branch: 'both', limit: 5 }),
        toolUse('t3', 'show_chart', { title: 'Today', kind: 'bar', unit: 'rupees', points: [{ label: 'Branch A', value: 2598 }] }),
      ] }),
      () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sales today are ₹2,598.' }] }),
    );
    const result = await createAssistant(store, provider)('branch-a', [{ role: 'user', text: 'What was the sale today?' }], now);

    expect(result).toEqual({ answer: 'Sales today are ₹2,598.', chart: { title: 'Today', kind: 'bar', unit: 'rupees', points: [{ label: 'Branch A', value: 2598 }] } });
    expect(calls[0]!.model).toBe('claude-opus-5-5');
    expect(calls[0]!.tools.map(item => item.name)).not.toContain('create_product');
    const followUp = calls[1]!.messages.at(-1)!;
    expect(followUp.role).toBe('user');
    const results = followUp.content as Anthropic.ToolResultBlockParam[];
    expect(results.map(item => item.tool_use_id)).toEqual(['t1', 't2', 't3']);
    expect(JSON.parse(results[0]!.content as string)).toMatchObject({ totalRupees: 2598, bills: 1 });
    expect(JSON.parse(results[0]!.content as string)).not.toHaveProperty('totalPaise');
    expect(JSON.stringify(results)).not.toMatch(/Private Person|98765/);
  });

  it('reports invalid tool input back to the model instead of failing', async () => {
    const { provider, calls } = scripted(
      () => ({ stop_reason: 'tool_use', content: [toolUse('t1', 'get_top_products', { period: 'forever', branch: 'both', rankBy: 'units', limit: 3 })] }),
      () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sorry.' }] }),
    );
    await createAssistant(new DemoStore(sampleCatalog), provider)('branch-a', [{ role: 'user', text: 'Top sellers forever?' }], now);
    expect((calls[1]!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]).toMatchObject({ is_error: true });
  });

  it('handles refusal, a missing key and the OpenRouter configuration', async () => {
    const store = new DemoStore(sampleCatalog);
    const refused = scripted(() => ({ stop_reason: 'refusal', content: [] }));
    expect((await createAssistant(store, refused.provider)('branch-a', [{ role: 'user', text: 'x' }], now)).answer).toMatch(/can't help/);
    await expect(createAssistant(store, null)('branch-a', [{ role: 'user', text: 'x' }], now)).rejects.toBeInstanceOf(AssistantUnavailableError);
    expect(resolveProvider({})).toBeNull();
    expect(resolveProvider({ OPENROUTER_API_KEY: 'test-key' })).toMatchObject({ name: 'OpenRouter', model: 'anthropic/claude-opus-5.5' });
    expect(resolveProvider({ ANTHROPIC_API_KEY: 'a', OPENROUTER_API_KEY: 'b' })).toMatchObject({ name: 'Anthropic', model: 'claude-opus-5-5' });
  });
});

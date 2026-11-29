/**
 * Simulated "AI" product entry: deterministic keyword rules, no model.
 * Pasted text is treated as data only. Fields it cannot find stay empty so a
 * person must enter them; nothing is saved until the person approves the form.
 */
import { parseRupeesToPaise } from '../domain/money.js';
export interface ProductDraft {
  name: string | null;
  category: string | null;
  detail: string | null;
  pricePaise: number | null;
  sku: string | null;
}

const categories: [RegExp, string, string][] = [
  [/\b(smart ?phone|phone|mobile)\b/i, 'Smartphones', 'PHONE'],
  [/\b(laptop|notebook|ultrabook)\b/i, 'Laptops', 'LAPTOP'],
  [/\b(smart ?watch|watch|fitness band)\b/i, 'Wearables', 'WATCH'],
  [/\b(headphones?|earbuds?|earphones?|speaker|soundbar)\b/i, 'Audio', 'AUDIO'],
  [/\b(charger|cable|adapter|case|cover|power ?bank)\b/i, 'Accessories', 'ACC'],
];
const colours = ['black', 'white', 'blue', 'silver', 'graphite', 'grey', 'gray', 'green', 'red', 'gold'];

export function draftProductFromText(input: string, existingSkus: readonly string[]): ProductDraft {
  const text = input.slice(0, 1000);
  const firstLine = text.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? '';
  const name = firstLine ? firstLine.replace(/[,.;:-]?\s*(₹|rs\.?|inr)\s*[\d,]+(\.\d{1,2})?.*$/i, '').slice(0, 80).trim() || null : null;
  const match = categories.find(([pattern]) => pattern.test(text));
  const price = /(?:₹|\brs\.?|\binr)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text)?.[1];
  const pricePaise = price ? parseRupeesToPaise(price) : null;
  const storage = /\b(\d{2,4})\s?(GB|TB)\b/i.exec(text);
  const colour = colours.find(item => new RegExp(`\\b${item}\\b`, 'i').test(text));
  const detailParts = [storage ? `${storage[1]} ${storage[2]!.toUpperCase()}` : null, colour ? colour[0]!.toUpperCase() + colour.slice(1) : null].filter(Boolean);
  let sku: string | null = null;
  if (match) {
    for (let index = 1; index < 100 && !sku; index += 1) {
      const candidate = `DEMO-${match[2]}-${String(index).padStart(2, '0')}`;
      if (!existingSkus.includes(candidate)) sku = candidate;
    }
  }
  return {
    name,
    category: match?.[1] ?? null,
    detail: detailParts.length ? detailParts.join(' · ') : null,
    pricePaise,
    sku,
  };
}

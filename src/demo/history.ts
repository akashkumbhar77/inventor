import type { Branch, DemoProduct, DemoSale, DemoSaleLine } from './store.js';

/** Deterministic pseudo-random numbers so the fictional history is the same on every start. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rough relative popularity by category: accessories sell often, laptops rarely. */
const popularity: Record<DemoProduct['icon'], number> = { accessory: 6, audio: 4, phone: 3, watch: 2, laptop: 1 };

/**
 * Builds a fictional sales history for the `days` days before `now` (today excluded),
 * for both branches. It is sample data for charts and questions only: it does not
 * change stock, cannot be returned against and never contains customer details.
 */
// Fictional footfall, 10 am to 8 pm: a lunchtime bump, a quiet mid-afternoon and a busy evening.
const hourWeights: [hour: number, weight: number][] = [[10, 2], [11, 4], [12, 6], [13, 5], [14, 2], [15, 3], [16, 5], [17, 8], [18, 10], [19, 7]];
const totalHourWeight = hourWeights.reduce((sum, [, weight]) => sum + weight, 0);
function sampleHour(roll: number): number {
  let left = roll * totalHourWeight;
  for (const [hour, weight] of hourWeights) {
    left -= weight;
    if (left < 0) return hour;
  }
  return 19;
}

export function generateSampleHistory(catalog: readonly DemoProduct[], now: Date, days = 30, seed = 2026): DemoSale[] {
  const random = seeded(seed);
  const pick = () => {
    const total = catalog.reduce((sum, product) => sum + popularity[product.icon], 0);
    let roll = random() * total;
    for (const product of catalog) {
      roll -= popularity[product.icon];
      if (roll <= 0) return product;
    }
    return catalog[catalog.length - 1]!;
  };
  const sales: DemoSale[] = [];
  const counters: Record<Branch, number> = { 'branch-a': 0, 'branch-b': 0 };
  for (let back = days; back >= 1; back -= 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    for (const branch of ['branch-a', 'branch-b'] as const) {
      const bills = Math.round((branch === 'branch-a' ? 5 : 3) + random() * 4 + (weekend ? 2 : 0));
      for (let bill = 0; bill < bills; bill += 1) {
        const lines = new Map<string, DemoSaleLine>();
        const lineCount = random() < 0.3 ? 2 : 1;
        for (let index = 0; index < lineCount; index += 1) {
          const product = pick();
          const quantity = product.icon === 'accessory' ? 1 + Math.floor(random() * 3) : 1;
          const existing = lines.get(product.sku);
          const total = (existing?.quantity ?? 0) + quantity;
          lines.set(product.sku, { sku: product.sku, name: product.name, detail: product.detail, category: product.category, quantity: total, unitPricePaise: product.pricePaise, discountPaise: 0, lineTotalPaise: product.pricePaise * total });
        }
        counters[branch] += 1;
        const issued = new Date(day.getFullYear(), day.getMonth(), day.getDate(), sampleHour(random()), Math.floor(random() * 60));
        const saleLines = [...lines.values()];
        sales.push({
          checkoutId: `sample-${branch}-${counters[branch]}`,
          invoiceNo: `SR/SAMPLE/${branch === 'branch-a' ? 'A' : 'B'}/${String(counters[branch]).padStart(4, '0')}`,
          issuedAt: issued.toISOString(),
          branch,
          buyerName: 'Sample customer',
          buyerPhone: '',
          salespersonName: '',
          totalPaise: saleLines.reduce((sum, line) => sum + line.lineTotalPaise, 0),
          lines: saleLines,
        });
      }
    }
  }
  return sales;
}

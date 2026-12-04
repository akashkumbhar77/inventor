import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import { looksLikeImei } from '../domain/barcode.js';

/** One phone: IMEI 1 and, for dual-SIM phones, IMEI 2. */
export interface PhoneUnit {
  imei: string;
  imei2?: string;
}

const STATUS_TEXT: Record<string, string> = { in_stock: 'in stock', sold: 'already sold', removed: 'removed from stock' };

/** Checks IMEIs are well formed and unique within the request. */
export function validateUnits(units: unknown): PhoneUnit[] {
  if (!Array.isArray(units) || units.length === 0) throw new Error('Scan the IMEI of each phone');
  const seen = new Set<string>();
  return units.map(unit => {
    const { imei, imei2 } = (unit ?? {}) as { imei?: unknown; imei2?: unknown };
    for (const code of imei2 === undefined ? [imei] : [imei, imei2]) {
      if (typeof code !== 'string' || !looksLikeImei(code)) throw new Error(`${String(code)} is not a valid IMEI`);
      if (seen.has(code)) throw new Error(`IMEI ${code} is entered twice`);
      seen.add(code);
    }
    return imei2 === undefined ? { imei: imei as string } : { imei: imei as string, imei2: imei2 as string };
  });
}

/** Records phones arriving in stock, each at its own purchase cost. Any IMEI already on record is refused. */
export function addUnits(database: CounterDatabase, branchId: string, sku: string, units: readonly PhoneUnit[], ref: { receiptId?: string; adjustmentId?: string }, createdAt: string, costPaise: number): void {
  const perUnit = database.prepare('SELECT imeis_per_unit FROM products WHERE sku = ?').get(sku)?.imeis_per_unit;
  if (perUnit !== 1 && perUnit !== 2) throw new Error('Set how many IMEIs each phone has (1 or 2) in Edit product first');
  for (const unit of units) {
    if ((unit.imei2 !== undefined) !== (perUnit === 2)) throw new Error(perUnit === 2 ? `Phone ${unit.imei} needs both IMEIs` : 'This product has 1 IMEI per phone');
  }
  const existing = database.prepare('SELECT u.status FROM serial_codes c JOIN serial_units u ON u.id = c.unit_id WHERE c.code = ?');
  const insertUnit = database.prepare(`INSERT INTO serial_units (id, sku, branch_id, imei, imei2, status, receipt_id, adjustment_id, created_at, updated_at, cost_paise)
    VALUES (?, ?, ?, ?, ?, 'in_stock', ?, ?, ?, ?, ?)`);
  const insertCode = database.prepare('INSERT INTO serial_codes (code, unit_id) VALUES (?, ?)');
  for (const unit of units) {
    for (const code of [unit.imei, unit.imei2].filter((value): value is string => value !== undefined)) {
      const found = existing.get(code);
      if (found) throw new Error(`IMEI ${code} is already recorded (${STATUS_TEXT[String(found.status)]})`);
    }
    const id = randomUUID();
    insertUnit.run(id, sku, branchId, unit.imei, unit.imei2 ?? null, ref.receiptId ?? null, ref.adjustmentId ?? null, createdAt, createdAt, costPaise);
    insertCode.run(unit.imei, id);
    if (unit.imei2) insertCode.run(unit.imei2, id);
  }
}

/** Total of the phones' own costs, or null if any phone has no recorded cost. */
const totalCost = (costs: (number | null)[]): number | null => (costs.some(cost => cost === null) ? null : costs.reduce<number>((sum, cost) => sum + cost!, 0));

/** Takes specific phones out of stock (sold or removed), found by either IMEI. Returns their IMEIs (for the bill) and their own total cost. */
export function takeUnits(database: CounterDatabase, branchId: string, sku: string, codes: readonly string[], status: 'sold' | 'removed', ref: { saleId?: string; adjustmentId?: string }, updatedAt: string): { phones: PhoneUnit[]; costPaise: number | null } {
  const find = database.prepare('SELECT u.id, u.sku, u.branch_id, u.imei, u.imei2, u.status, u.cost_paise FROM serial_codes c JOIN serial_units u ON u.id = c.unit_id WHERE c.code = ?');
  const costs: (number | null)[] = [];
  const update = database.prepare('UPDATE serial_units SET status = ?, sale_id = coalesce(?, sale_id), adjustment_id = coalesce(?, adjustment_id), updated_at = ? WHERE id = ?');
  const taken = new Set<string>();
  const phones = codes.map(code => {
    const unit = find.get(code);
    if (!unit) throw new Error(`IMEI ${code} is not in stock`);
    if (unit.sku !== sku) throw new Error(`IMEI ${code} belongs to a different product`);
    if (unit.branch_id !== branchId || unit.status !== 'in_stock') throw new Error(`IMEI ${code} is ${unit.branch_id !== branchId ? 'at another branch' : STATUS_TEXT[String(unit.status)]}`);
    if (taken.has(String(unit.id))) throw new Error(`IMEI ${code} is the same phone as another IMEI on this bill`);
    taken.add(String(unit.id));
    update.run(status, ref.saleId ?? null, ref.adjustmentId ?? null, updatedAt, String(unit.id));
    costs.push(unit.cost_paise === null ? null : Number(unit.cost_paise));
    return unit.imei2 === null ? { imei: String(unit.imei) } : { imei: String(unit.imei), imei2: String(unit.imei2) };
  });
  return { phones, costPaise: totalCost(costs) };
}

/** Puts phones removed by a correction back in stock at their own stored cost (e.g. a wrong correction). */
export function restoreUnits(database: CounterDatabase, branchId: string, sku: string, codes: readonly string[], adjustmentId: string, updatedAt: string): number | null {
  const find = database.prepare('SELECT u.id, u.sku, u.branch_id, u.status, u.cost_paise FROM serial_codes c JOIN serial_units u ON u.id = c.unit_id WHERE c.code = ?');
  const update = database.prepare("UPDATE serial_units SET status = 'in_stock', adjustment_id = ?, updated_at = ? WHERE id = ?");
  const restored = new Set<string>();
  const costs = codes.map(code => {
    const unit = find.get(code);
    if (!unit || unit.sku !== sku || unit.branch_id !== branchId || unit.status !== 'removed') {
      throw new Error(`IMEI ${code} was not removed from this product here; new phones are added through Receive stock`);
    }
    if (restored.has(String(unit.id))) throw new Error(`IMEI ${code} is the same phone as another IMEI listed`);
    restored.add(String(unit.id));
    update.run(adjustmentId, updatedAt, String(unit.id));
    return unit.cost_paise === null ? null : Number(unit.cost_paise);
  });
  return totalCost(costs);
}

/** Looks up a phone by either IMEI, for scanning at the counter. */
export function findPhone(database: CounterDatabase, code: string): { sku: string; imei: string; imei2: string | null; status: string; atThisBranch: boolean } | null {
  const unit = database.prepare(`SELECT u.sku, u.imei, u.imei2, u.status, u.branch_id = d.branch_id AS here
    FROM serial_codes c JOIN serial_units u ON u.id = c.unit_id JOIN devices d WHERE c.code = ?`).get(code);
  if (!unit) return null;
  return { sku: String(unit.sku), imei: String(unit.imei), imei2: unit.imei2 === null ? null : String(unit.imei2), status: String(unit.status), atThisBranch: unit.here === 1 };
}

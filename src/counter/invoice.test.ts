import type { CounterDatabase } from './sqlite.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashPin } from '../auth/pin.js';
import type { Actor } from '../domain/permissions.js';
import { cacheUser } from './auth.js';
import { openCounterDatabase } from './database.js';
import type { BillEmail } from './email.js';
import { getInvoice, listCatalog, listRecentBills, whatsappMessage, whatsappUrl } from './invoice.js';
import { completeSale } from './sale.js';
import { createCounterSession } from './session.js';
import { TEST_SHOP } from './test-fixtures.js';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const cashier: Actor = { userId: 'user-cashier-a', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000 };
const manager: Actor = { userId: 'user-manager-a', grants: [{ branchId: 'branch-a', role: 'manager' }], authenticatedAt: NOW - 60_000 };
const open: CounterDatabase[] = [];

function seeded(): CounterDatabase {
  const database = openCounterDatabase(':memory:');
  open.push(database);
  database.exec(`
    INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A');
    INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES
      ('DEMO-CABLE-01', 'Demo USB-C cable', 29900, 1, 1, '8544', 1800),
      ('DEMO-CASE-01', 'Demo phone case', 49900, 1, 1, '3926', 1800),
      ('DEMO-NOTAX-01', 'Demo item without GST', 100, 1, 1, NULL, NULL);
    INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 10);
  `);
  return database;
}

const sell = (database: CounterDatabase, checkoutId: string, customer?: { name?: string; mobile?: string; whatsappConsent?: boolean }) =>
  completeSale(database, manager, { checkoutId, branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2, discountPaise: 1800 }], payment: { method: 'upi' }, customer }, NOW);

afterEach(() => open.splice(0).forEach(database => database.close()));

describe('catalog', () => {
  it('lists sellable products with this branch stock, hiding products missing GST details', () => {
    expect(listCatalog(seeded())).toEqual([
      { sku: 'DEMO-CABLE-01', name: 'Demo USB-C cable', pricePaise: 29900, gstRateBp: 1800, hsnCode: '8544', stock: 10, barcodes: [], serialTracked: false, imeisPerUnit: null, priceVersion: 1 },
      { sku: 'DEMO-CASE-01', name: 'Demo phone case', pricePaise: 49900, gstRateBp: 1800, hsnCode: '3926', stock: 0, barcodes: [], serialTracked: false, imeisPerUnit: null, priceVersion: 1 },
    ]);
  });
});

describe('customers', () => {
  it('stores the mobile only with WhatsApp consent and keeps the bill after the customer is deleted', () => {
    const database = seeded();
    const withConsent = sell(database, 'c-1', { name: ' Demo Customer ', mobile: '9876543210', whatsappConsent: true });
    sell(database, 'c-2', { name: 'No Consent', mobile: '9123456789' });
    expect(database.prepare('SELECT name, mobile FROM customers').all()).toEqual([{ name: 'Demo Customer', mobile: '9876543210' }]);
    expect(getInvoice(database, withConsent.saleId)).toMatchObject({ customerName: 'Demo Customer', customerMobile: '9876543210' });

    database.exec('DELETE FROM customers');
    expect(getInvoice(database, withConsent.saleId)).toMatchObject({ customerName: 'Demo Customer', customerMobile: null });
  });

  it.each([
    [{ mobile: '12345' }],
    [{ mobile: '5876543210' }],
    [{ whatsappConsent: true }],
    [{ name: 'x'.repeat(81) }],
  ])('rejects invalid customer details %#', customer => {
    const database = seeded();
    expect(() => sell(database, 'c-1', customer)).toThrow();
    expect(database.prepare('SELECT COUNT(*) AS n FROM sales').get()!.n).toBe(0);
  });
});

describe('invoice', () => {
  it('reads the stored bill back with GST totals, words and the test-bill mark', () => {
    const database = seeded();
    const { saleId } = sell(database, 'c-1', { name: 'Demo Customer' });
    const invoice = getInvoice(database, saleId);
    expect(invoice).toMatchObject({
      invoiceNumber: 'A/2026-27/0001', testBill: true, customerName: 'Demo Customer', customerMobile: null,
      totals: { discountPaise: 1800, taxablePaise: 58000, cgstPaise: 5220, sgstPaise: 5220, amountPaise: 68440 },
      amountInWords: 'INR Six Hundred Eighty Four and Forty Paise Only',
      payment: { method: 'upi', tenderedPaise: null, changePaise: 0 },
    });
    expect(invoice.lines).toEqual([{
      lineNo: 1, sku: 'DEMO-CABLE-01', name: 'Demo USB-C cable', hsnCode: '8544', pricePaise: 29900, quantity: 2, gstRateBp: 1800,
      discountPaise: 1800, taxablePaise: 58000, cgstPaise: 5220, sgstPaise: 5220, amountPaise: 68440, imeis: [],
    }]);
  });

  it('marks bills made after test mode is switched off as real, and keeps earlier test bills marked', () => {
    const database = seeded();
    const test = sell(database, 'c-1');
    database.exec('UPDATE devices SET test_mode = 0');
    const real = sell(database, 'c-2');
    expect(getInvoice(database, test.saleId).testBill).toBe(true);
    expect(getInvoice(database, real.saleId).testBill).toBe(false);
    // Live bills are titled "Bill", with no test wording, until tax invoices are switched on (decided 2026-12-04).
    const message = whatsappMessage(getInvoice(database, real.saleId), TEST_SHOP);
    expect(message).toContain('Bill A/2026-27/0002');
    expect(message).not.toMatch(/TEST|Tax Invoice/);
  });

  it('refuses unknown bills and bills from another branch', () => {
    const database = seeded();
    const { saleId } = sell(database, 'c-1');
    expect(() => getInvoice(database, 'missing')).toThrow('Bill not found');
    database.exec("UPDATE devices SET branch_id = 'branch-b'");
    expect(() => getInvoice(database, saleId)).toThrow('Bill not found');
  });
});

describe('recent bills', () => {
  it('lists this branch bills newest first by save order, even when the clock went backwards', () => {
    const database = seeded();
    const first = sell(database, 'c-1', { name: 'Demo Customer' });
    database.exec('UPDATE devices SET last_seen_at = 0');
    const second = completeSale(database, { ...cashier, authenticatedAt: NOW - 7_200_000 }, { checkoutId: 'c-2', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'card' } }, NOW - 3_600_000);
    expect(listRecentBills(database).map(bill => bill.saleId)).toEqual([second.saleId, first.saleId]);
    expect(listRecentBills(database)[1]).toMatchObject({ invoiceNumber: 'A/2026-27/0001', totalPaise: 68440, customerName: 'Demo Customer' });
    expect(() => createCounterSession(database, TEST_SHOP, () => NOW).recentBills()).toThrow('Sign in first');
  });
});

describe('WhatsApp', () => {
  it('builds a click-to-chat link carrying the bill text', () => {
    const database = seeded();
    const { saleId } = sell(database, 'c-1');
    const text = whatsappMessage(getInvoice(database, saleId), TEST_SHOP);
    expect(text.split('\n').slice(0, 3)).toEqual(['*TEST BILL – NOT VALID*', '*DEMO MOBILE STORE*', expect.stringMatching(/^Bill A\/2026-27\/0001 · /)]);
    expect(text).toContain('*Net amount: ₹684.40*');
    const url = whatsappUrl('9876543210', text);
    expect(url.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(decodeURIComponent(url.split('text=')[1]!)).toBe(text);
    expect(() => whatsappUrl('98765', text)).toThrow();
  });

  it('requires sign-in and a mobile number through the session', async () => {
    const database = seeded();
    const { saleId } = sell(database, 'c-1', { mobile: '9876543210', whatsappConsent: true });
    const session = createCounterSession(database, TEST_SHOP, () => NOW);
    expect(() => session.whatsappLink(saleId)).toThrow('Sign in first');
    expect(() => session.catalog()).toThrow('Sign in first');
    expect(() => session.invoice(saleId)).toThrow('Sign in first');
  });
});

describe('email', () => {
  it('requires sign-in, sends the stored bill and audits without the address', async () => {
    const database = seeded();
    const { saleId } = sell(database, 'c-1');
    cacheUser(database, { id: 'user-cashier-a', name: 'Demo Cashier', pinHash: await hashPin('482913'), grants: cashier.grants, onlineVerifiedAt: NOW - 60_000, active: true });
    const session = createCounterSession(database, TEST_SHOP, () => NOW);
    const send = vi.fn(async (_email: BillEmail) => {});
    await expect(session.emailBill(saleId, 'customer@example.com', send)).rejects.toThrow('Sign in first');

    await session.signIn('user-cashier-a', '482913');
    await expect(session.emailBill(saleId, 'nope', send)).rejects.toThrow('Enter a valid email address');
    expect(send).not.toHaveBeenCalled();
    await session.emailBill(saleId, 'customer@example.com', send);
    const email = send.mock.calls[0]![0];
    expect(email).toMatchObject({ to: 'customer@example.com', subject: 'TEST BILL – NOT VALID – DEMO MOBILE STORE Bill A/2026-27/0001', fileName: 'Bill-A-2026-27-0001.pdf' });
    expect(email.text.split('\n')[0]).toBe('TEST BILL – NOT VALID');
    expect(email.text).toContain('Net amount: ₹684.40');
    const audit = database.prepare("SELECT * FROM audit_events WHERE action = 'bill.emailed'").all();
    expect(audit).toEqual([expect.objectContaining({ user_id: 'user-cashier-a', entity_id: saleId })]);
    expect(JSON.stringify(audit)).not.toContain('customer@example.com');
  });

  it('does not audit a send that failed', async () => {
    const database = seeded();
    const { saleId } = sell(database, 'c-1');
    cacheUser(database, { id: 'user-cashier-a', name: 'Demo Cashier', pinHash: await hashPin('482913'), grants: cashier.grants, onlineVerifiedAt: NOW - 60_000, active: true });
    const session = createCounterSession(database, TEST_SHOP, () => NOW);
    await session.signIn('user-cashier-a', '482913');
    await expect(session.emailBill(saleId, 'customer@example.com', async () => { throw new Error('Email not sent (401)'); })).rejects.toThrow('Email not sent');
    expect(database.prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'bill.emailed'").get()?.n).toBe(0);
  });
});

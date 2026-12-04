// Development only: provisions a counter database with fictional staff and products until the central
// server can provision real ones. Usage: tsx src/counter/dev-seed.ts <profile-dir>
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashPin } from '../auth/pin.js';
import { cacheUser } from './auth.js';
import { openCounterDatabase } from './database.js';
import { addUnits } from './serials.js';

export const DEV_STAFF = [
  { id: 'dev-owner', name: 'Demo Owner', pin: '246810', role: 'owner' as const },
  { id: 'dev-cashier', name: 'Demo Cashier', pin: '135790', role: 'cashier' as const },
  { id: 'dev-manager', name: 'Demo Manager', pin: '975310', role: 'manager' as const },
];

// Fictional barcodes in the GS1 in-store range (200–299), so they can never match a real product.
// Columns: SKU, name, price before GST, HSN, GST bp, stock, box barcode, purchase cost before GST.
const products = [
  ['DEMO-PHONE-01', 'Demo smartphone 128 GB', 1299900, '8517', 1800, 3, '2000001000014', 1050000],
  ['DEMO-CABLE-01', 'Demo USB-C cable 1 m', 29900, '8544', 1800, 25, '2000001000021', 12000],
  ['DEMO-CHARGER-01', 'Demo 20 W charger', 79900, '8504', 1800, 12, '2000001000038', 45000],
  ['DEMO-EARBUDS-01', 'Demo wireless earbuds', 149900, '8518', 1800, 8, '2000001000045', 90000],
  ['DEMO-CASE-01', 'Demo phone case', 49900, '3926', 1800, 30, null, 15000],
] as const;

/** Fictional, Luhn-valid IMEIs for the tracked demo phone (never real devices). Phones are dual SIM: pairs 0/1, 2/3 and 4/5 are in stock. */
export const DEV_IMEIS = ['100000000000108', '100000000000116', '100000000000124', '100000000000132', '100000000000140', '100000000000157', '100000000000165', '100000000000173', '100000000000181', '100000000000199'] as const;

export async function seedDevCounter(profileDir: string, now = Date.now()): Promise<'seeded' | 'refreshed'> {
  mkdirSync(profileDir, { recursive: true });
  const database = openCounterDatabase(join(profileDir, 'counter.db'), { now });
  try {
    const provisioned = database.prepare('SELECT COUNT(*) AS n FROM devices').get()!.n !== 0;
    if (provisioned) {
      // Only dev staff exist here; keep their fictional offline sign-in fresh so the dev counter stays usable.
      const ids = DEV_STAFF.map(staff => staff.id);
      if (database.prepare(`SELECT COUNT(*) AS n FROM users WHERE id NOT IN (${ids.map(() => '?').join(', ')})`).get(...ids)!.n !== 0) {
        throw new Error('Refusing to touch a counter that has non-development users');
      }
      database.prepare('UPDATE users SET online_verified_at = ?').run(now);
      return 'refreshed';
    }
    database.exec("INSERT INTO devices (id, branch_id, branch_code) VALUES ('dev-device-a', 'branch-a', 'A')");
    const product = database.prepare('INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES (?, ?, ?, 1, 1, ?, ?)');
    const stock = database.prepare("INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise) VALUES ('branch-a', ?, ?, ?)");
    const barcode = database.prepare('INSERT INTO product_barcodes (code, sku, created_at) VALUES (?, ?, ?)');
    for (const [sku, name, price, hsn, rate, quantity, code, cost] of products) {
      product.run(sku, name, price, hsn, rate);
      stock.run(sku, quantity, quantity * cost);
      if (code) barcode.run(code, sku, new Date(now).toISOString());
    }
    database.exec("UPDATE products SET serial_tracked = 1, imeis_per_unit = 2 WHERE sku = 'DEMO-PHONE-01'");
    addUnits(database, 'branch-a', 'DEMO-PHONE-01', [
      { imei: DEV_IMEIS[0], imei2: DEV_IMEIS[1] }, { imei: DEV_IMEIS[2], imei2: DEV_IMEIS[3] }, { imei: DEV_IMEIS[4], imei2: DEV_IMEIS[5] },
    ], {}, new Date(now).toISOString(), 1050000);
    for (const staff of DEV_STAFF) {
      cacheUser(database, { id: staff.id, name: staff.name, pinHash: await hashPin(staff.pin), grants: [{ branchId: 'branch-a', role: staff.role }], onlineVerifiedAt: now, active: true });
    }
    return 'seeded';
  } finally {
    database.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const dir = process.argv[2];
  if (!dir) throw new Error('Usage: tsx src/counter/dev-seed.ts <profile-dir>');
  const outcome = await seedDevCounter(resolve(dir));
  console.log(`Development counter ${outcome} (fictional data). PINs: ${DEV_STAFF.map(staff => `${staff.name} ${staff.pin}`).join(', ')}`);
}

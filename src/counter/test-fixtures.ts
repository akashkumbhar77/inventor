import type { ShopProfile } from './invoice.js';

/** Fictional shop for tests and the dev counter. The real profile lives only in config/shop-profile.json. */
export const TEST_SHOP: ShopProfile = {
  name: 'DEMO MOBILE STORE',
  tagline: 'Fictional shop for testing',
  address: '1 Example Road, Pune 411001',
  phone: '9000000000',
  proprietor: 'Demo Owner',
  gstin: '27AAAPZ1234C1Z0',
  terms: ['Test terms only.'],
  blessings: ['|| Test ||', '|| Only ||'],
  logoText: 'DMS',
  returnPolicy: 'Test return policy.',
};

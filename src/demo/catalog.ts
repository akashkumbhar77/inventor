import type { DemoProduct } from './store.js';

/** Fictional products. Barcodes use the GS1 200–299 in-store prefix range, so they match no real product. */
export const sampleCatalog: DemoProduct[] = [
  { sku: 'DEMO-PHONE-01', barcodes: ['2004000000013'], name: 'Demo smartphone', detail: '128 GB · Graphite', category: 'Smartphones', pricePaise: 4999000, stocks: { 'branch-a': 12, 'branch-b': 8 }, reorder: 4, icon: 'phone' },
  { sku: 'DEMO-PHONE-02', barcodes: ['2004000000020'], name: 'Demo smartphone Pro', detail: '256 GB · Black', category: 'Smartphones', pricePaise: 7499900, stocks: { 'branch-a': 4, 'branch-b': 3 }, reorder: 5, icon: 'phone' },
  { sku: 'DEMO-AUDIO-01', barcodes: ['2004000000037'], name: 'Wireless headphones', detail: 'Over-ear · Black', category: 'Audio', pricePaise: 2999000, stocks: { 'branch-a': 8, 'branch-b': 6 }, reorder: 4, icon: 'audio' },
  { sku: 'DEMO-LAPTOP-01', barcodes: ['2004000000044'], name: 'Slim laptop', detail: '13-inch · 256 GB', category: 'Laptops', pricePaise: 11490000, stocks: { 'branch-a': 3, 'branch-b': 2 }, reorder: 3, icon: 'laptop' },
  { sku: 'DEMO-AUDIO-02', barcodes: ['2004000000051'], name: 'Portable speaker', detail: 'Bluetooth · Blue', category: 'Audio', pricePaise: 999900, stocks: { 'branch-a': 15, 'branch-b': 11 }, reorder: 5, icon: 'audio' },
  { sku: 'DEMO-WATCH-01', barcodes: ['2004000000068'], name: 'Smart watch', detail: '40 mm · Silver', category: 'Wearables', pricePaise: 2990000, stocks: { 'branch-a': 6, 'branch-b': 4 }, reorder: 4, icon: 'watch' },
  { sku: 'DEMO-CABLE-01', barcodes: ['2004000000075'], name: 'USB-C cable', detail: '1 metre · Black', category: 'Accessories', pricePaise: 129900, stocks: { 'branch-a': 10, 'branch-b': 3 }, reorder: 4, icon: 'accessory' },
];
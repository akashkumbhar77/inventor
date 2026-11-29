# Fictional Sample Data

These examples are synthetic and are only for design discussions, demos and isolated tests. They are not shop inventory, tax documents, approved import specifications or payment records. Replace them only with sanitized, owner-approved material; never commit customer names, phone numbers, serial numbers, payment details or secrets.

## 1. Product and Opening Stock Example

See [example products](examples/products.csv). Branch A and Branch B are placeholders. Money is in integer paise: `129900` means INR 1,299.00. Stock and reorder quantities are whole units.

| Column | Meaning |
| --- | --- |
| `sku` | Fictional, organization-unique product variant identifier. |
| `name`, `variant`, `category` | Product description and grouping. |
| `cost_paise`, `selling_price_paise` | Illustrative cost and sale price, not tax-inclusive or approved pricing. |
| `branch_a_stock`, `branch_b_stock` | Fictional opening quantities for each placeholder branch. |
| `reorder_level` | Example threshold per branch; actual branch-specific policy is undecided. |
| `serial_tracked` | Whether individual identifiers would be required; example includes no actual serial numbers. |

Before a real import, define the final schema, unit rules, CSV validation, serial associations, opening-balance reconciliation and error/partial-import behavior. For serial-tracked rows, the example aggregate stock is illustrative only; actual serial identities and their relationships must be collected and reconciled before using those records operationally. The CSV alone is not sufficient to initialize serial-tracked inventory.

## 2. Purchase Order and Partial Receipt Example

| Field | Fictional value |
| --- | --- |
| Supplier | Demo Supplier A |
| Reference | `DEMO-PO-001` |
| Destination | Branch A |
| Item | `DEMO-CABLE-01` |
| Ordered / first delivery | 5 units / 3 units |
| Expected unit cost | 75000 paise |

If the example starting balance is 10, receiving 3 units increases Branch A's balance to 13. The order has 2 units still outstanding. A later receipt must create a separate movement; a missing quantity must not be silently received.

## 3. Sample Sale Summary

This is a fictional test summary, **not an invoice or GST-compliant receipt**. It records no real payment.

| Field | Fictional value |
| --- | --- |
| Branch | Branch A |
| Item | `DEMO-CABLE-01` |
| Quantity / unit price | 2 / 129900 paise |
| Subtotal and total for this untaxed example | 259800 paise |
| Payment method | Cash, simulated |

From an opening quantity of 10, completing this sale leaves 8 units at Branch A. See the [offline acceptance scenarios](DELIVERY_PLAN.md) for restart and duplicate-sync expectations. GST, tax, invoice formats and payment-provider confirmation are deferred, not assumed to be unnecessary for production.
# Stockroom Development Preview

This React/Vite interface, Electron shell and local NestJS demo service use fictional data and are **not ready for shop operations**. The previous browser demo remains separate.

## Run

With Node.js 24 or later, from the project root:

```sh
npm install
npm run demo
```

Open `http://127.0.0.1:5174/` on this machine.

To turn on the AI assistant, create a `.env` file in the project folder (it is git-ignored) containing `ANTHROPIC_API_KEY=<your key>`, then start the demo. The API service prints whether the assistant is on. Without a key everything else works and the chat shows a setup message. The assistant needs internet, costs a small amount per question, and sends the question plus the fictional demo figures it looks up to Anthropic. The AI provider is still an open owner decision (see [business decisions](../docs/BUSINESS_DECISIONS.md)), so treat this as a preview. To let the owner ask by voice (Marathi or English), also add `SARVAM_API_KEY=<your key>`. The **Speak** button on Insights records up to 25 seconds, the demo API sends the recording to Sarvam AI for speech-to-text (the language is detected, so Marathi works even with the app in English), and the text goes to the assistant like a typed question. The answer to a spoken question is read aloud with Sarvam text-to-speech (a Marathi voice for Marathi answers), and **Listen** on any answer reads it again. Voice needs internet and costs a small amount per question and answer; Sarvam's retention terms have not been reviewed yet. Voice works in a browser (Chrome, Edge, Safari) opened on `127.0.0.1` or `localhost`, and in the Electron preview (`npm run desktop`). The preview forwards its `/api/demo/*` requests to the demo API on `127.0.0.1:4311` and nowhere else, so start `npm run demo:api` first. Electron grants only the microphone, and only to the preview and local demo pages; the billing counter grants no permissions and makes no network calls. `npm run test:voice-live` sends one sample recording and one answer to Sarvam to check the key, Marathi recognition and read-aloud. The demo API listens only on `127.0.0.1:4311`. Keep the command running during the presentation. Both ports must be available.

For the standalone interface without demo checkout, run `npm run dev`. For the Electron development window, run:

```sh
npm run desktop
```

The desktop command builds the renderer and Electron main process before opening the window. It does not create or migrate a production database. Development assets are bundled locally; the desktop window does not require the Vite server.

## Production counter (in development)

`npm run counter:dev` opens the production billing counter (Electron `--counter` mode) on a git-ignored `.counter-dev` profile with fictional staff and products. Development PINs: Demo Cashier `135790`, Demo Owner `246810`, Demo Manager `975310` (stock corrections only). The demo smartphone is tracked by IMEI; it has 2 IMEIs per phone; fictional in-stock pairs are `100000000000108`/`100000000000116`, `100000000000124`/`100000000000132` and `100000000000140`/`100000000000157`. The owner's Stock tab also has Edit product and Test scanner. Delete `.counter-dev` after updating to reseed. Bills use the real shop profile in `config/shop-profile.json` but are always marked **TEST BILL – NOT VALID** until go-live. Scan a box barcode to add it to the bill (fictional dev barcodes: `2000001000014` phone, `2000001000021` cable, `2000001000038` charger, `2000001000045` earbuds). Signed in as the owner, an unknown barcode can be added as a new product or linked to an existing one, and the Stock tab adds products without a barcode and receives stock. `npm run test:counter` runs the end-to-end check on a throwaway profile with a fictional shop. The `counter:dev` script uses macOS/Linux shell syntax.

`npm run dist:win` builds an unsigned Windows test installer (x64 + ARM64) in `release/`. An installed build always opens the counter and, on first launch, asks for the branch (A or B) and the owner's name and PIN. See [Windows test install](../docs/WINDOWS_POC.md).

## Implemented

- Switch between English and Marathi using the header control. The selection applies to the demo interface for the current session; product names and other entered data are not translated. Some service errors, AI-generated answers and bill details such as the amount in words can remain in English. Marathi wording has not yet been reviewed by a fluent speaker.
- Browse and search a fictional catalog, view sample stock by branch and build a temporary cart.
- Calculate totals in integer paise, prevent cart quantities exceeding sample stock, and confirm before discarding a draft on branch changes or starting a new cart.
- In `npm run demo` mode, complete a fictional sale against the local NestJS service and see the selected branch's sample stock change. The service keeps data in memory across page reloads, resets it when stopped, and offers a confirmation-protected sample reset. Pending demo checkout recovery is limited to the current browser tab's session storage.
- In `npm run demo` mode, the owner demo screens also work against the same in-memory service:
  - **Discounts** (Billing): each cart line can get a discount in rupees (off the whole line) or as a percentage (up to two decimals, rounded half up to the paisa). A discounted sale needs the salesperson's name, typed at the counter; it is not proof of who gave it. The bill shows the discount, GST is worked out on the discounted amount, Activity shows the discount and salesperson on the sale, and returns are valued at the discounted price actually paid. The salesperson's name is not sent to the AI assistant. Demo assumptions for the owner to confirm: no discount limit beyond the line price, no reason or approval step, and any salesperson may give one (see [business decisions](../docs/BUSINESS_DECISIONS.md)).
  - **Add product** (Inventory): new products start with 0 units at both branches.
  - **Receive stock**: direct receiving without a purchase order, with an optional fictional supplier reference.
  - **Returns**: against a past bill at the selling branch, capped at the quantity still returnable. Only items marked fit for resale go back into stock; no refund is recorded.
  - **Transfers**: dispatch removes stock from the sending branch, a clearly labelled **Simulate sync** step stands in for real synchronization, and the receiving branch accepts what arrived. A shortfall is recorded for review, not adjusted silently.
  - **Activity**: every stock change with its reference and the balance after it (fictional, not an audit trail).
  - **Insights**: charts of daily sales (30 days), top sellers, sales by category and by branch, using a fictional 30-day **sample sales history** plus today's demo activity; rule-based "needs attention" cards; and a rule-based product draft a person must approve.
  - **AI assistant (real Claude)**: on the Insights screen the owner can ask questions such as "What were today's sales?" or "What is running low at Branch B?". The local demo service sends the question to Claude (`claude-opus-5-5`) through the Anthropic API. Claude answers only through read-only lookups of the demo data (sales summaries, top products, categories, inventory, stock movements, transfers) and can attach a small chart. It has no tool that changes data, and customer names and phone numbers are never sent.
  - **Barcode scanning**: USB or Bluetooth scanners in keyboard mode (they type the code and press Enter). Scan on Billing to add to the cart, on Receive stock or Transfers to pick the product (each repeat scan adds one), on Returns to add the item to the chosen bill as fit or not fit for resale (with no bill chosen, the newest bill at the branch that still has the item to return is picked), or on Inventory to find it. Scans work without clicking the scan box first. Codes can be any of a product's barcodes (GTIN check digit verified; a product can have up to 10, for example the manufacturer code from different packaging) or its SKU. The shop does not need its own labels: an unknown manufacturer barcode can be **linked to an existing product** in one step, or used to **add a new product** with the barcode filled in, after which the app returns to the screen it was scanned on with that product picked. Sample products carry fictional barcodes in the GS1 200–299 in-store range. Not yet tested with the branches' real scanners.
  - Each change uses an operation ID, so a retried request is applied at most once.
- Run a sandboxed Electron development shell with locally served assets. A desktop smoke test checks its security configuration and main cart interactions on the current machine.

## Not Yet Implemented

The demo API is unauthenticated, local-only and in-memory. It does not record real payments, provide durable storage or perform branch synchronization. Closing the service resets all fictional stock and sales. The standalone browser and Electron previews still have checkout disabled. Authentication, roles and approvals, durable counter storage, real branch synchronization, purchase orders, refunds and production reporting are not connected. The AI assistant is a demo integration only: no AI evaluation, cost limits or approved provider terms exist yet. Return, transfer and receiving rules shown in the demo are assumptions for the owner to confirm (see [business decisions](../docs/BUSINESS_DECISIONS.md)). Do not use this preview for real customers or business data.

The Electron build has not been validated on either Windows counter, packaged or signed. The [offline-sale spike](../spikes/offline-sale/README.md) is a separate test-only experiment and is not connected to this interface. See the [delivery plan](../docs/DELIVERY_PLAN.md) and [technology stack](../docs/TECH_STACK.md) for the remaining proof-of-concept and production gates.

## Checks

```sh
npm run typecheck
npm run lint
npm run test:coverage
npm run test:desktop
npm run test:demo-ui
npm run test:demo-walkthrough
```

`test:desktop` rebuilds both parts and launches Electron on the current operating system; it is not a Windows compatibility test. `test:demo-walkthrough` clicks through every demo screen in order (set `DEMO_SCREENSHOTS=<folder>` to save screenshots). `test:demo-ui` and `test:demo-walkthrough` use isolated, ephemeral demo services and do not reset a running presentation. Coverage includes tested domain and spike modules, not the whole interface or desktop process.
# Contributing to ReceiptPulse

ReceiptPulse gets better with every store it supports. Not every chain is everywhere, so if your local store shows your receipts on its website, you can add it. This guide is mostly about that.

## Ground rules

- **Never commit real receipts.** No real exports, screenshots, HAR files or JSON dumps from your account. Use made-up data in tests, samples and screenshots. Hide names, addresses, card digits and order numbers in anything you share.
- **The extension only talks to the store's own website,** using the signed-in user's session. It never sends receipts anywhere else. Pull requests that add analytics, remote code or third-party requests won't be merged.
- **Never store login tokens.** If a site needs a token, fetch it in the tab, use it, and drop it.
- **No new dependencies without a reason.** The extension ships ExcelJS and nothing else.
- Copy in the extension says prices are user-reported. Never "official", "verified" or "accurate". Store names are plain text, no logos.

## Run it locally

1. `chrome://extensions` → turn on Developer mode → **Load unpacked** → pick the `extension/` folder.
2. Open a supported store's orders page while signed in and click the ReceiptPulse icon.
3. After editing, click the reload icon on the extension card and reload the store tab.

To check an export, open the file on https://receiptpulse.com/my-receipts/ (read in your browser, nothing uploaded).

## Add a store

### 1. Find out how the store's site loads receipts

Sign in, open your purchase history, and watch the browser's Network tab (filter by Fetch/XHR) while the list and one receipt load. You're looking for JSON responses with the receipt list and the items on a receipt. Write down:

- the list and detail requests (method, URL, required headers or body), and whether they work with just the page's cookies;
- the fields for date, store name and city/state, order total, and per item: name, quantity, line price, size, and weight for weighed items or fuel;
- how much history the site keeps, and whether fast requests get blocked.

Put it in `docs/stores/<store>.md`. [docs/stores/albertsons.md](docs/stores/albertsons.md) is the model write-up. [docs/stores/kroger.md](docs/stores/kroger.md) shows how to read receipts as the store's own page loads them. Leave your own store numbers, addresses and receipt counts out of it.

### 2. Is it a banner of a store we already support?

Check this first, it may be a two-line change.

- **Albertsons family** (Safeway, Vons, Jewel-Osco, Randalls, Shaw's, Acme and others): if the orders page and `/order-account/api/instore` look the same as in `docs/stores/albertsons.md`, add the host to `host_permissions` in `manifest.json` and to the `tomthumb` regex in `popup.js`. The banner name comes from the hostname.
- **Kroger family** (Ralphs, King Soopers, Fred Meyer, Smith's, Fry's, QFC and others): add the host to `host_permissions`, to both `content_scripts` matches and to the Kroger regex in `popup.js`. `background.js` also hard-codes `www.kroger.com` (`collectKroger` and `krogerFetch`); the first Kroger banner pull request should switch those to the tab's own hostname.

Then update the store lists (step 4) and test with a real account.

### 3. Add the export (extension)

All paths are in `extension/`. Copy the Tom Thumb flow; it's the simplest.

1. **`manifest.json`**: add `https://www.<store>.com/*` to `host_permissions`. Add `content_scripts` only if you need the Kroger-style page capture.
2. **`popup.js`**: add a regex branch where the popup picks `store` from the tab URL, a title in `setStoreTitle(...)`, and an intro line (`elements.ttIntro.textContent`). All stores share one panel; no new HTML needed.
3. **`background.js`**:
   - Add the store to `STORES` (`label`, `file`).
   - In `fetchStoreList`, return a list of `{key, date, total, kind, store?}` (`kind` is a short label like `In-store` or `Fuel`; `key` must be stable so "already exported" works).
   - Write a collector like `collectAlbertsons` that runs a self-contained function in the user's tab with `runInTab(tabId, func, args, world)`. Functions are serialized into the page, so they can't use outside variables. Use `world: 'MAIN'` only if the site wraps `fetch` for bot protection. Set `job.loadedKeys` to the keys you actually fetched.
   - Map each receipt to the order shape with a small function like `tomThumbToOrder`, and add your store where `startStoreExport` picks the mapper.
4. **The order shape** that `excel_export.js` takes:
   ```js
   {
     orderId: 'string',
     orderDate: 'Dec 6, 2026',             // "Mon D, YYYY"
     orderTotal: 41.87,                     // what was charged, tax included
     storeLocation: { storeName: 'Store Name #123', city: 'Springfield', state: 'TX' },
     items: [
       { productName: 'Whole Milk, 1 Gallon', quantity: 2, price: '$6.56',   // price = line total
         weight: '' },                                                      // or '2.31 lb', '12.8 gal'
     ],
   }
   ```
   Start `storeName` with the chain name ("Costco Plano"), because the website groups by it. Unit prices come from `weight`, or from a size in the product name ("16 oz", "12 ct"); no store-specific code needed.
5. **`popup.html`**: add the store to the "Sign in and open one of these pages" list and the How it works list.

Storage (`rp_exported_<store>`) and the notification and file name come from `STORES`, so they work without extra code.

### 4. Update the store lists

Update the store list in the manifest `description` (max 132 characters) and in `popup.html`.

The website (receipt viewer, store lists, "not affiliated with" lines) is maintained separately. The viewer needs no changes if `storeName` starts with the chain name. Say in your pull request which store you added, and the maintainer will update the site.

### 5. Test and open the pull request

- Export from a real signed-in account: a few receipts, including a weighed item and fuel if the store has them. Open the file on the My receipts page and check prices, unit prices, dates, city and order totals.
- Run a second export: receipts already exported should start unchecked.
- In the pull request, say which store, what you tested (receipt count, weighed items, fuel), and anything the site does oddly. Don't attach real receipt files.

A maintainer will check it with their own account where possible before it ships to the Chrome Web Store.

## Other contributions

Bug fixes, viewer improvements and better unit-price parsing are welcome. For anything larger, open an issue first so we can agree on the approach.

# Kroger: how purchase history and receipt details load on kroger.com

Found by inspecting the signed-in page `https://www.kroger.com/mypurchases` (December 2026). Kroger's bot protection makes this the hard case; read it before you try a store with Akamai or similar protection.

## Endpoints

1. List: `GET /atlas/v1/post-order/v1/purchase-history-search?pageNo=<n>&pageSize=50`, header `X-Kroger-Channel: WEB`
   -> `data.postOrderSearch = {data: [...], isLastPage, pageNo, pageSize, pageTotal}`.
   Each entry: `receiptKey` (`division~store~date~terminal~transaction`), `purchaseType` (IN_STORE | FUEL), `total` ("USD 12.34"), `createdDateTime.value` (UTC), `lineItems` (UPCs only). About two years of history.
2. Detail: `POST /atlas/v1/purchase-history/v2/details`, body `["<purchaseKey>"]`, headers `content-type: application/json`, `X-Kroger-Channel: WEB`, `x-isreceipt: true`.
   purchaseKey = `<date>_<division>_<store>_<terminal>_<transaction>` (the `/mypurchases/detail/<key>` URL). The `~` receiptKey returns 404.
   -> `data.purchaseHistoryDetails[0]` with `items[]`, `costSummary` (`total`, `subTotal`, `totalTax`, `couponTotal`), `storeInfo` (`vanityName`, `address.cityTown`, `address.stateProvince`), `receiptCreateDateTime.value` (UTC), `paymentDetails` (masked card; never exported).

## Item fields (`items[].purchasedData`)

`displayInfo.description`, `displayInfo.customerFacingSize` ("16 oz"), `isWeighted`, `itemType` (NORMAL | FUEL), `quantityInfo.received`, `pricingInfo.totalPricePaid` / `unitPricePaid` / `originalUnitPrice` / `priceModifiers` ("USD x.xx" strings), `upc`.
- Weighed items: `received` is the weight in lb, `unitPricePaid` is per lb.
- Fuel: `received` is gallons, `unitPricePaid` is per gallon.

## Totals

Item `totalPricePaid` sums + `totalTax` == `costSummary.total` on almost every receipt; the exceptions have a receipt-level coupon or fee. Use `costSummary.total` as the order total.

## Bot protection, and why the extension never requests details

- The page's own detail requests carry an `Akamai-BM-Telemetry` header set by Kroger's app code. Requests without it get a small budget, then fail with `ERR_HTTP2_PROTOCOL_ERROR` ("Failed to fetch"). Pacing doesn't fix it.
- The block is per browser session: a fresh page load lets Akamai's sensor (`/akam/13/...`) report again. Ad blockers that block that path make it worse.
- So the extension records instead of requesting: `kroger_capture.js` (MAIN world, `document_start`) wraps `XMLHttpRequest`, and when Kroger's own page loads `/purchase-history/v2/details` with 200 it posts the response to `kroger_bridge.js` (isolated world), which forwards it to the service worker. Export opens each selected receipt's detail page in the Kroger tab, waits for the capture, then moves on.
- The receipt list still uses a normal request in the MAIN world (the list endpoint isn't cut off).

## Other banners (not tested)

Kroger's regional banners (Ralphs, King Soopers, Fred Meyer, Smith's, Fry's, QFC, Dillons, Pick 'n Save, Mariano's and others) appear to run the same site platform. They may need only host permissions and URL matches. Each needs a real test before release.

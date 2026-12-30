# Kroger: how purchase history and receipt details load on kroger.com

Found by inspecting the signed-in page `https://www.kroger.com/mypurchases` (December 2026). Kroger works differently from the other stores: the extension reads receipts as Kroger's own page loads them.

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
- `customerFacingSize` also comes as "1/2 gal", "9 3/8 oz" and "8 ct / 16 oz". After the slash it is usually the whole pack, but sometimes one piece ("8 ct / 1.3 oz" bars). `LIGHTEST_PIECE` in `excel_export.js` tells them apart by kind of product; kinds it doesn't list keep the size as written.

## Totals

Item `totalPricePaid` sums + `totalTax` == `costSummary.total` on almost every receipt; the exceptions have a receipt-level coupon or fee. Use `costSummary.total` as the order total.

## How the extension reads receipts

- The extension doesn't request receipt details itself. Export opens each selected receipt's page in the Kroger tab, and Kroger's page loads the receipt as usual.
- `kroger_capture.js` reads that response in the page and passes it to `kroger_bridge.js`, which forwards it to the service worker. Then the export moves on to the next receipt.
- The receipt list is a normal request from the signed-in page.

## Other banners (not tested)

Kroger's regional banners (Ralphs, King Soopers, Fred Meyer, Smith's, Fry's, QFC, Dillons, Pick 'n Save, Mariano's and others) appear to run the same site platform. They may need only host permissions and URL matches. Each needs a real test before release.

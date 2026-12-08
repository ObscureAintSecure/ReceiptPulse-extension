# CVS: how in-store receipts load on cvs.com

Found by inspecting the signed-in Purchases page at `https://www.cvs.com/account/order/order-history` (December 2026). In-store receipts show up there for ExtraCare members.

## Endpoints (same-origin, cookies required)

Both use headers `Accept: application/json`, `Content-Type: application/json`, `x-new-encrypt: Y` and an `x-api-key` that the page's own JavaScript bundle sends (the same for every user).

1. Receipt list: `POST /api/retail/orders/v1/list`, body
   `{"orders":{"ecCardNo":"<ExtraCare short card number>","memberId":["<encrypted member id>"],"numberOfMonths":18,"category":[],"status":[],"type":[]},"page":{"number":1,"totalResults":50}}`
   -> `{statusCode:"0000", page:{totalOrders, isLastPage}, orders:[{number, type:["STORE"], date (UTC), totalCost, status, items:{rx, fs}}]}`.
   The site offers up to 18 months of history.
   Order numbers look like `<store>-<register>-<transaction>-<YYYYMMDD>`.
2. Receipt detail: `POST /api/retail/orders/v1/details`, body `{"orderNumber":"<number>","memberId":[...],"ecCardNo":"<...>","orderType":"STORE"}`
   -> `order` with `cost {subTotal, tax, total, state}`, `inStore[{fsItems[], pickupStoreId}]`, `paymentMethod` (masked card) and more. UI route: `/account/order/order-details/<number>?type=STORE`.

`memberId` and `ecCardNo` come from the signed-in profile. The page sends both in its own list request on load, so the extension reads them from that request instead of calling the profile service.

## Item fields (`inStore[].fsItems[]`)

`name`, `itemId` (CVS item number, not a UPC), `itemSize` + `itemSizeUOM` ("1.89" "OZ", "1.00" "EACH"), `qty`, `priceTotal`, `priceFinal`, `savings`, `lineTotalWithoutTax`.

## Store

Receipts don't include the store's name or address. The store number is the first part of the order number (also `pickupStoreId`), and `cost.state` gives the state.

## Totals

`cost.subTotal` + `cost.tax` == `cost.total`. Use `cost.total` as the order total.

## Prescriptions

Pharmacy items are health data. The extension exports only front-store items (`fsItems`) and never reads prescription fields. Payment details never leave the extension.

## Bot protection

CVS runs a bot manager. Run requests from the page context, keep them paced, and don't call endpoints the page itself doesn't call.

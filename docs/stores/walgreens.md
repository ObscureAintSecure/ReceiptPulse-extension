# Walgreens: how in-store receipts load on walgreens.com

Found by inspecting the signed-in Order Status & History page (`https://www.walgreens.com/orderhistory/orders-ui`, "In-store orders" filter) in December 2026. In-store receipts appear only for myWalgreens members.

## Endpoints (same-origin, cookies required)

1. Receipt list: `POST /orderhistory/v1/orders/search` with headers `Content-Type: application/json; charset=utf-8` and `X-XSRF-TOKEN: <content of <meta name="_csrf">>` (the page's CSRF token; requests without it get 403).
   Body: `{"filter":{"type":["ALL"],"fromDate":{"day":"DD","month":"MM","year":YYYY},"toDate":{...},"filterType":"INSTORE","tab":"ONLINE","p":1,"s":100,"sortColumn":"purchaseDate","sortType":"DESC"}}`
   -> `orders[]` with `storeDescription` ("Store #<n> - CITY, ST"), `storeNumber`, `purchaseDateObj` (store local time), `purchaseTranID`, `rfn`, `priceInfo.total`, `status`. About 2 years of history.
2. Receipt detail: there's no JSON endpoint. `GET /orderhistory/order/details-ui?PurchaseTransID=<id>&ordertype=store&purchaseYear=YYYY&purchaseMonth=MM&purchaseDay=DD` returns HTML with an inline `window.__APP_INITIAL_STATE__ = {...};`. The receipt is at `purchaseDetails.order`: `items[]`, `priceInfo {itemSubTotal, tax, orderTotal, savings}`, store fields and payment tenders.

## Item fields (`order.items[]`)

`productInfo.baseInfo.displayName` (size is part of the name, e.g. "... 9.25OZ"), `fulfillmentInfo.quantityOrdered`, `priceInfo.rawTotalSalePrice` (line total), `upc`.

## Totals

`itemSubTotal` + `tax` == `orderTotal`. Use `orderTotal`.

## Prescriptions and personal data

Prescription history is on a separate page. The page state also carries the shopper's profile id, rewards balances and payment tenders: the extension never keeps or exports them.

## Sign-in gotcha

A "remembered" session greets you by name but redirects order-history pages to the guest order lookup. Signing in fully fixes it.

## Bot protection

Walgreens runs a bot manager. Run requests from the page context and keep them paced.

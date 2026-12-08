# Albertsons platform (Tom Thumb, Albertsons): how in-store receipts load

Found by inspecting the signed-in "In-store" tab of `https://www.tomthumb.com/order-account/orders` (December 2026). Use it as the model write-up for a new store.

## Endpoints (same-origin, cookies required)

1. Token: `GET /bin/safeway/unified/userinfo?banner=<banner>&rand=<random>` returns JSON with `SWY_SHOP_TOKEN` (~1.4k chars). The session cookie is HttpOnly, so this is how to get the token. Never log or store the token or the rest of this response (it carries personal data).
2. Club card: readable cookie `SWY_SHARED_SESSION_INFO` (URL-encoded JSON) at `info.COMMON.clubCard`.
3. Receipt list: `POST /order-account/api/instore`, header `content-type: text/plain;charset=UTF-8`, body
   `{"params":{"clubcard":"<card>","client-section":"purchase"},"token":"<SWY_SHOP_TOKEN>","banner":"<banner>"}`
   -> `{"receipts":[{_id, posDateTime, dateString ("Jan 15, 2026"), itemCount, finalTotal ("12.34"), source (INSTORE|FUEL), storeName, includesFuel, includesReturn, paymentType}]}`. About a year of history.
4. Receipt detail: same endpoint, `params: {"clubcard":"<card>","id":"<_id>"}` -> `{"receipts":[{...}]}` with `items[]`, `address{city,state}`, `storeName`, `finalTotal`, `reducedPriceTotal`, `taxAmount`, `basketDiscounts`, `tenders` (masked card). UI route: `/order-account/orders/instore/<_id>`.
   Without `token` the endpoint returns 422.

`<banner>` is the site's second-level domain (`tomthumb`, `albertsons`, ...). The extension takes it from the hostname.

## Item fields

`name`, `quantity`, `weightItem`, `regularPrice`, `reducedPrice`, `regularPriceTotal`, `discountTotal`, `reducedPriceTotal`, `department`, `id` (UPC-like), `bpn`, `lineItemType`, `isFuel`.
- Weighed items: `quantity` is sometimes the weight (e.g. 2.82), sometimes 1. No separate weight or unit field.
- Fuel: one item, `quantity` = gallons, `reducedPrice` = price per gallon.
- `name` is "Item name not found" for roughly 6% of items.

## Totals

- Receipt `reducedPriceTotal` + `taxAmount` == `finalTotal`. Use `finalTotal` as the order total (it matches the card charge).
- Item totals + tax don't always add up to `finalTotal`: some "Member/4u" coupon savings sit only at basket level and aren't allocated to items.

## Rate limits

Three parallel detail requests for ~70 receipts took about 9 s with no throttling seen.

## Other banners (not tested)

The same platform runs safeway.com, vons.com, jewelosco.com, randalls.com, shaws.com, acmemarkets.com, pavilions.com, starmarket.com and others. If their orders page and API match, support may only need the hostname added (see CONTRIBUTING.md). Each one needs a real test with a signed-in account before release.

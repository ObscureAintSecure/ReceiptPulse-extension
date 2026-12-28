# Target: how store receipts and online orders load on target.com

Found by inspecting the signed-in purchase history at `https://www.target.com/orders` (December 2026). The page has an Online tab and an In-store tab. In-store purchases show up when they're linked to the account (Target Circle, a saved card, or the app).

## Requests

All requests go to `https://api.target.com` with the signed-in cookies (`credentials: 'include'`) and an `x-api-key` header. The key is the public one Target's own pages carry in `window.__CONFIG__` (`defaultServicesApiKey`), the same for every visitor. Without it the API answers 401 "Invalid Key".

1. In-store list: `GET /guest_order_aggregations/v1/order_history?page_number=<n>&page_size=10&order_purchase_type=STORE&pending_order=true&shipt_status=true`
   -> `{orders[], total_orders, total_pages}`. Each order: `store_receipt_id`, `store_id`, `placed_date` (store local time with offset), `order_type` (`STORES` or `EXCHANGE`), `summary.grand_total`, `address[]` (the store's city and state).
   The page size must be 10; other sizes get 400 `ERR_INVALID_PAGE_SIZE`. About two years of history.
2. In-store receipt: `GET /post_orders/v1/orders/<store_receipt_id>/store`
   -> `order_date` (UTC), `summary {total_product_price, total_taxes, total_adjustments, adjustments[], grand_total}`, `addresses[]` (store), `packages[{grouping_metadata.status, order_lines[]}]`, plus payment and barcode fields the extension doesn't read.
3. Online list: `GET /post_orders/v1/orders/history?page_number=<n>&page_size=10&order_purchase_type=ONLINE`
4. Online order: `GET /post_orders/v1/<order_number>`. Lines are grouped in packages by fulfillment (pickup, shipping, digital); canceled packages have a status with `CANCEL` in it.

## Item fields (`order_lines[]`)

`quantity`, `line_type` (`REGULARITEM`, `GROCERY`, `Phy_Gift_Card`, ...), `item.description` (HTML entities like `&#39;`; the size is in the name, "- 14.1oz"), `item.unit_price` (paid per unit, after sale prices), `item.list_price` (regular price), `item.tcin`, `item.dpci`, and on online orders sometimes `item.upc`.

## What the export does

- Order total: `summary.grand_total` (what was charged).
- Price: `unit_price` x quantity. Regular price: `list_price` x quantity. Discount: the difference.
- Basket-level promotions (`summary.adjustments`, for example buy one get one) and RedCard savings are not split over items, so on those receipts item prices add up to more than what was paid.
- Weighed produce ("... - price per lb") comes as quantity 1 at the per-pound price, with no weight. When a receipt has exactly one such line, the difference between `total_product_price` and the item sum is its extra weight, so the export fills in the weight and the line total. With two or more, they keep the per-pound price and no weight.
- Sizes come from the name. After a slash, Target usually gives the package total ("4pk/1lb", "3ct/22oz", "4pk/496ct"). Drinks with a container word are per container: "32pk/16.9 fl oz Bottles" is 32 x 16.9 fl oz. "20oz (1lb 4oz)" is read as 1.25 lb.
- Gift cards, exchanges and canceled orders are left out. Prescription lines would be left out too (Target pharmacies are run by CVS and none were seen on Target receipts).
- Digital items carry redeemable download codes in the order data. The extension reads only the item fields above and never those codes.
- Store name is `Target #<store number>` with the store's city and state. Online orders are `Target pickup` (with the pickup store's city) or `Target online` (no city; the shipping address is never read).

## Bot protection

Target runs a bot manager. Run requests from the page context (`world: 'MAIN'`) and pace them (about 2 seconds per receipt).

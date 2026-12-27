# ReceiptPulse extension

A Chrome and Firefox extension that exports your receipts from a store's website to an Excel file, one row per item. It runs in your browser, uses your own signed-in session, and sends nothing to ReceiptPulse.

Open the exported file on https://receiptpulse.com/my-receipts/ to chart prices over time and compare stores. The file is read in your browser, never uploaded.

## Supported stores

Walmart, Kroger, Tom Thumb, Albertsons, CVS, Walgreens and Target, in the US.

Your store isn't here? Many grocery chains show receipts on their website, and adding one is a self-contained change. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Regional banners of Albertsons and Kroger may be the quickest wins.

## Layout

| Path | What |
|---|---|
| `extension/` | The extension (Manifest V3). Load it unpacked to develop. |
| `scripts/build.py` | Builds the Chrome and Firefox packages into `dist/`. |
| `firefox/` | The official ExcelJS 4.4.0 file the Firefox package uses. |
| `docs/stores/` | How each supported store's website loads receipts. |
| `assets/` | Source logo and icon art. `extension/generate_icons.py` builds the toolbar icons from it. |

## Privacy

The extension only talks to the store website you're signed in to. Receipts are saved to your computer as an Excel file. It keeps a little data in the browser's extension storage (which receipts you exported, the Walmart order list, Kroger receipts it has read, CVS store towns) so later exports only fetch new receipts. Full policy: https://receiptpulse.com/privacy/

ReceiptPulse is not affiliated with Walmart, Kroger, Albertsons, Tom Thumb, CVS, Walgreens, Target or any other retailer.

## License

[MIT](LICENSE). The Archivo font is under the SIL Open Font License (`extension/fonts/Archivo-OFL.txt`). ExcelJS is MIT-licensed.

"""Build the store packages from extension/ (run from anywhere: python scripts/build.py).

  dist/receiptpulse-<version>-chrome.zip   Chrome Web Store (also Edge, Brave)
  dist/receiptpulse-<version>-firefox.zip  addons.mozilla.org

Both hold the same file names. Two differ for Firefox: manifest.json (no extension service workers, an
add-on ID and a data collection declaration) and ExcelJS (the untouched npm 4.4.0 file from firefox/,
because Mozilla's reviewers compare libraries with their official release).
"""
import hashlib
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC, DIST = ROOT / "extension", ROOT / "dist"
FILES = [
    "manifest.json", "background.js", "content.js", "excel_export.js", "exceljs.bare.min.js",
    "kroger_bridge.js", "kroger_capture.js", "cvs_capture.js", "popup.html", "popup.css", "popup.js",
    "fonts/archivo-var.woff2", "fonts/Archivo-OFL.txt",
    "images/icon16.png", "images/icon32.png", "images/icon48.png", "images/icon128.png", "images/logo-header.png",
]


def firefox_manifest(manifest):
    m = json.loads(json.dumps(manifest))
    m["background"] = {"scripts": ["exceljs.bare.min.js", "excel_export.js", "background.js"]}
    m["browser_specific_settings"] = {"gecko": {
        "id": "receiptpulse@receiptpulse.com",      # permanent once the add-on is on addons.mozilla.org
        "strict_min_version": "140.0",              # first desktop version with data_collection_permissions
        "data_collection_permissions": {"required": ["none"]},
    }}
    return m


# exceljs@4.4.0, dist/exceljs.bare.min.js on npm
EXCELJS_SHA256 = "b039e32bfb7164dadd84a6973b30200dc07e1b58e1f21c546378fca6920a1f94"


def firefox_exceljs():
    data = (ROOT / "firefox" / "exceljs.bare.min.js").read_bytes()
    if hashlib.sha256(data).hexdigest() != EXCELJS_SHA256:
        raise SystemExit("firefox/exceljs.bare.min.js isn't the official exceljs 4.4.0 file (line endings changed?)")
    return data


def build(path, replaced):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name in FILES:
            z.writestr(name, replaced.get(name) or (SRC / name).read_bytes())
    print(f"{path.relative_to(ROOT)}  {len(FILES)} files  {path.stat().st_size:,} bytes")


if __name__ == "__main__":
    text = (SRC / "manifest.json").read_text(encoding="utf-8")
    manifest = json.loads(text)
    DIST.mkdir(exist_ok=True)
    base = f"receiptpulse-{manifest['version']}"
    build(DIST / f"{base}-chrome.zip", {})
    build(DIST / f"{base}-firefox.zip", {
        "manifest.json": json.dumps(firefox_manifest(manifest), indent=2) + "\n",
        "exceljs.bare.min.js": firefox_exceljs(),
    })
